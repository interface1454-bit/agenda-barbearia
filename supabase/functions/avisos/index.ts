// Edge Function "avisos" (versão 1.26): envia avisos em push para o celular do barbeiro/dono.
// Modos: chave (chave pública VAPID), teste (usuário logado), nova/cancelou/resumo (só o banco, com x-segredo).
// As chaves ficam na tabela sistema_chaves (só o servidor lê). Nada de chave no código.
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2.120.0";

const URL_SB = Deno.env.get("SUPABASE_URL")!;
const db = createClient(URL_SB, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const SITE = "https://interface1454-bit.github.io/agenda-barbearia/";
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const resp = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

// ---------- horário de Brasília (sem horário de verão) ----------
const OFF = -3 * 3600e3;
const local = (d = new Date()) => new Date(d.getTime() + OFF);
const isoLocal = (d = new Date()) => local(d).toISOString().slice(0, 10);
const horaLocal = (d: string | Date) => local(new Date(d)).toISOString().slice(11, 16);
const iniDia = (iso: string) => new Date(iso + "T00:00:00-03:00");
const somaDias = (iso: string, n: number) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dow = (iso: string) => new Date(iso + "T12:00:00Z").getUTCDay();
const DIAS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
const ddmm = (iso: string) => iso.slice(8, 10) + "/" + iso.slice(5, 7);
const reais = (v: number) => "R$ " + v.toFixed(2).replace(".", ",").replace(/\B(?=(\d{3})+(?!\d))/g, ".");
const minDe = (t: string) => { const [h, m] = t.slice(0, 5).split(":").map(Number); return h * 60 + m; };
const primeiroNome = (n: string) => (n || "").trim().split(/\s+/)[0] || "";

// ---------- chaves ----------
let CH: { segredo: string; vapid_publica: string; vapid_privada: string } | null = null;
async function chaves() {
  if (CH) return CH;
  let { data } = await db.from("sistema_chaves").select("segredo, vapid_publica, vapid_privada").eq("id", 1).single();
  if (!data?.vapid_publica) {
    const k = webpush.generateVAPIDKeys();
    await db.from("sistema_chaves").update({ vapid_publica: k.publicKey, vapid_privada: k.privateKey }).eq("id", 1).is("vapid_publica", null);
    ({ data } = await db.from("sistema_chaves").select("segredo, vapid_publica, vapid_privada").eq("id", 1).single());
  }
  CH = data as typeof CH;
  webpush.setVapidDetails("https://interface1454-bit.github.io", CH!.vapid_publica, CH!.vapid_privada);
  return CH!;
}

// ---------- envio ----------
async function enviar(perfis: string[], msg: { title: string; body: string; url?: string; tag?: string }) {
  if (!perfis.length) return 0;
  await chaves();
  const { data: subs } = await db.from("push_inscricoes").select("id, endpoint, p256dh, auth").in("perfil_id", perfis).eq("ativo", true);
  let ok = 0;
  await Promise.all((subs || []).map(async (s) => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify({ ...msg, url: msg.url || SITE }), { TTL: 6 * 3600, urgency: "high" });
      ok++;
    } catch (e: any) {
      const codigo = e?.statusCode;
      // aparelho desinstalou ou trocou: só desliga (não apaga nada)
      await db.from("push_inscricoes").update({ ultimo_erro: String(codigo || e?.message || e).slice(0, 200), ...(codigo === 404 || codigo === 410 ? { ativo: false } : {}) }).eq("id", s.id);
    }
  }));
  return ok;
}

// Quem recebe aviso de um agendamento: donos da barbearia, admins e o barbeiro do horário (se tiver login)
async function destinatarios(barbearia_id: string, profissional_id: string, campo: "nova_marcacao" | "cancelamento", exceto?: string) {
  // donos da barbearia e administradores do sistema (o admin acompanha todas as barbearias)
  const { data: donos } = await db.from("perfis").select("id").eq("ativo", true).or(`and(barbearia_id.eq.${barbearia_id},papel.eq.dono),papel.eq.admin`);
  const { data: prof } = await db.from("profissionais").select("perfil_id").eq("id", profissional_id).maybeSingle();
  const ids = new Set<string>([...(donos || []).map((d) => d.id), ...(prof?.perfil_id ? [prof.perfil_id] : [])]);
  if (exceto) ids.delete(exceto);
  if (!ids.size) return [];
  const { data: prefs } = await db.from("preferencias_aviso").select(`perfil_id, ${campo}`).in("perfil_id", [...ids]);
  const desligado = new Set((prefs || []).filter((p: any) => p[campo] === false).map((p: any) => p.perfil_id));
  return [...ids].filter((i) => !desligado.has(i));
}

async function avisoAgendamento(tipo: "nova" | "cancelou", id: string, por?: string, simular = false) {
  const { data: a } = await db.from("agendamentos").select("*, profissionais(nome)").eq("id", id).maybeSingle();
  if (!a) return { enviados: 0 };
  const dia = isoLocal(new Date(a.inicio)), hora = horaLocal(a.inicio);
  const quando = (dia === isoLocal() ? "hoje" : dia === somaDias(isoLocal(), 1) ? "amanhã" : `${DIAS[dow(dia)]} ${ddmm(dia)}`) + ` às ${hora}`;
  const cli = primeiroNome(a.cliente_nome), prof = a.profissionais?.nome ? ` com ${primeiroNome(a.profissionais.nome)}` : "";
  let msg: { title: string; body: string; url?: string };
  if (tipo === "nova") {
    const trocou = /Trocou de (\d\d\/\d\d \d\d:\d\d)/.exec(a.observacao || "");
    msg = trocou
      ? { title: "Cliente trocou de horário", body: `${cli} saiu de ${trocou[1]} para ${quando}${prof}.` }
      : { title: "Nova marcação", body: `${cli} marcou ${a.servico_nome} ${quando}${prof}.` };
  } else {
    msg = a.cancelado_por === "cliente"
      ? { title: "Cliente desistiu do horário", body: `${cli} cancelou ${a.servico_nome} de ${quando}${prof}. O horário ficou livre.` }
      : { title: "Horário cancelado", body: `${a.servico_nome} de ${cli}, ${quando}${prof}, foi cancelado pela barbearia.` };
  }
  // 1.26: se tem gente na lista de espera desse dia, o aviso de cancelamento já chama para ela
  if (tipo === "cancelou") {
    const { count } = await db.from("lista_espera").select("id", { count: "exact", head: true })
      .eq("barbearia_id", a.barbearia_id).eq("dia", dia).eq("status", "aguardando").or(`profissional_id.is.null,profissional_id.eq.${a.profissional_id}`);
    if (count) msg = { ...msg, body: `${msg.body} ${count} na lista de espera: toque para chamar.`, url: `${SITE}?espera=${dia}` };
  }
  const para = await destinatarios(a.barbearia_id, a.profissional_id, tipo === "nova" ? "nova_marcacao" : "cancelamento", por || undefined);
  if (simular) return { msg, para };
  return { enviados: await enviar(para, { ...msg, tag: "ag-" + a.id }) };
}

// ---------- resumo do fim do dia ----------
async function resumoDe(perfil: any) {
  const hoje = isoLocal(), amanha = somaDias(hoje, 1);
  const bid = perfil.barbearia_id;
  let profIds: string[] | null = null; // null = barbearia toda (dono)
  if (perfil.papel === "barbeiro") {
    const { data } = await db.from("profissionais").select("id").eq("perfil_id", perfil.id);
    profIds = (data || []).map((p) => p.id);
    if (!profIds.length) return null;
  }
  const filtro = (q: any) => profIds ? q.in("profissional_id", profIds) : q;
  // histórico de 90 dias para o recorde
  const { data: hist } = await filtro(db.from("agendamentos").select("inicio, fim, preco, status")
    .eq("barbearia_id", bid).gte("inicio", iniDia(somaDias(hoje, -90)).toISOString()).lt("inicio", iniDia(amanha).toISOString()));
  const porDia: Record<string, number> = {};
  let fat = 0, n = 0, minCad = 0, semBaixa = 0;
  for (const a of hist || []) {
    const d = isoLocal(new Date(a.inicio));
    if (a.status === "concluido") porDia[d] = (porDia[d] || 0) + Number(a.preco || 0);
    if (d === hoje) {
      if (a.status === "concluido") { fat += Number(a.preco || 0); n++; minCad += (new Date(a.fim).getTime() - new Date(a.inicio).getTime()) / 60000; }
      if (["pendente", "confirmado"].includes(a.status) && new Date(a.inicio) < new Date()) semBaixa++;
    }
  }
  const melhorAntes = Math.max(0, ...Object.entries(porDia).filter(([d]) => d !== hoje).map(([, v]) => v));
  const linhas: string[] = [];
  let titulo = "Resumo do dia";
  const nome = primeiroNome(perfil.nome);
  const tempo = minCad >= 60 ? `${Math.floor(minCad / 60)}h${String(Math.round(minCad % 60)).padStart(2, "0")}` : `${Math.round(minCad)} min`;
  if (fat > 0 && melhorAntes > 0 && fat > melhorAntes) {
    titulo = `Parabéns, ${nome}! Recorde batido`;
    linhas.push(`Hoje você fez ${reais(fat)} em ${n} atendimento${n > 1 ? "s" : ""} (${tempo} de cadeira). O recorde anterior era ${reais(melhorAntes)}.`);
  } else if (n > 0) {
    linhas.push(`Hoje: ${reais(fat)} em ${n} atendimento${n > 1 ? "s" : ""} (${tempo} de cadeira).`);
  } else {
    linhas.push("Hoje não teve atendimento concluído.");
  }
  if (semBaixa) linhas.push(`${semBaixa} horário${semBaixa > 1 ? "s" : ""} de hoje ainda sem baixa.`);

  // próximos 6 dias: amanhã (hora do 1º cliente) e dia lotado
  const fimJan = somaDias(hoje, 7);
  const { data: fut } = await filtro(db.from("agendamentos").select("inicio, fim, profissional_id")
    .eq("barbearia_id", bid).in("status", ["pendente", "confirmado"]).gte("inicio", iniDia(amanha).toISOString()).lt("inicio", iniDia(fimJan).toISOString()).order("inicio"));
  const amanhaAg = (fut || []).filter((a: any) => isoLocal(new Date(a.inicio)) === amanha);
  if (amanhaAg.length) linhas.push(`Amanhã: ${amanhaAg.length} cliente${amanhaAg.length > 1 ? "s" : ""}, o primeiro às ${horaLocal(amanhaAg[0].inicio)}. Toque para mandar o lembrete no WhatsApp.`);
  else linhas.push("Amanhã ainda não tem cliente marcado.");

  const { data: hs } = await db.from("horarios_funcionamento").select("*").eq("barbearia_id", bid).eq("ativo", true);
  let qProfs = db.from("profissionais").select("id, folgas, entra, sai").eq("barbearia_id", bid).eq("ativo", true);
  if (profIds) qProfs = qProfs.in("id", profIds);
  const { data: profs } = await qProfs;
  for (let i = 1; i < 7; i++) {
    const d = somaDias(hoje, i), h = (hs || []).find((x: any) => x.dia_semana === dow(d));
    if (!h) continue;
    let cap = 0;
    for (const p of profs || []) {
      if ((p.folgas || []).includes(dow(d))) continue;
      const ini = Math.max(minDe(h.abre), p.entra ? minDe(p.entra) : 0), fim = Math.min(minDe(h.fecha), p.sai ? minDe(p.sai) : 1440);
      let m = Math.max(0, fim - ini);
      if (h.almoco_ini && h.almoco_fim) m -= Math.max(0, Math.min(fim, minDe(h.almoco_fim)) - Math.max(ini, minDe(h.almoco_ini)));
      cap += m;
    }
    if (cap <= 0) continue;
    const usado = (fut || []).filter((a: any) => isoLocal(new Date(a.inicio)) === d).reduce((s: number, a: any) => s + (new Date(a.fim).getTime() - new Date(a.inicio).getTime()) / 60000, 0);
    const pct = Math.round((usado / cap) * 100);
    if (pct >= 85) { linhas.push(`Atenção: agenda de ${DIAS[dow(d)]} (${ddmm(d)}) ${pct >= 100 ? "lotada" : "quase lotada (" + pct + "%)"}.`); break; }
  }
  return { title: titulo, body: linhas.join("\n"), tag: "resumo-" + hoje, url: amanhaAg.length ? `${SITE}?lembrar=1` : undefined };
}

async function rodarResumos() {
  const agora = horaLocal(new Date()), hoje = isoLocal();
  const { data: subs } = await db.from("push_inscricoes").select("perfil_id").eq("ativo", true);
  const ids = [...new Set((subs || []).map((s) => s.perfil_id))];
  if (!ids.length) return { enviados: 0 };
  const { data: perfis } = await db.from("perfis").select("id, nome, papel, barbearia_id, ativo").in("id", ids);
  const { data: prefs } = await db.from("preferencias_aviso").select("*").in("perfil_id", ids);
  let total = 0;
  for (const p of perfis || []) {
    if (!p.ativo || !p.barbearia_id || !["dono", "barbeiro"].includes(p.papel)) continue;
    const pr: any = (prefs || []).find((x: any) => x.perfil_id === p.id) || { resumo_diario: true, hora_resumo: "20:00" };
    if (!pr.resumo_diario || String(pr.hora_resumo).slice(0, 5) > agora || pr.ultimo_resumo === hoje) continue;
    await db.from("preferencias_aviso").upsert({ perfil_id: p.id, ultimo_resumo: hoje }, { onConflict: "perfil_id" });
    try { const m = await resumoDe(p); if (m) total += await enviar([p.id], m); } catch (e) { console.error("resumo", p.id, e); }
  }
  return { enviados: total };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return resp("ok");
  try {
    const corpo = await req.json().catch(() => ({}));
    const tipo = corpo.tipo;
    if (tipo === "chave") return resp({ chave: (await chaves()).vapid_publica });
    if (tipo === "teste" || tipo === "previa") {
      const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      const { data: u } = await db.auth.getUser(jwt);
      if (!u?.user) return resp({ erro: "Faça login de novo." }, 401);
      const { data: p } = await db.from("perfis").select("id, nome, papel, barbearia_id, ativo").eq("id", u.user.id).single();
      const msg = tipo === "teste"
        ? { title: "Avisos ligados", body: `Pronto, ${primeiroNome(p?.nome)}! Este celular vai receber os avisos da agenda.` }
        : (p?.barbearia_id ? await resumoDe(p) : null) || { title: "Resumo do dia", body: "Sem barbearia ligada a este usuário." };
      return resp({ enviados: await enviar([u.user.id], msg) });
    }
    const ch = await chaves();
    if (req.headers.get("x-segredo") !== ch.segredo) return resp({ erro: "não autorizado" }, 401);
    if (tipo === "nova" || tipo === "cancelou") return resp(await avisoAgendamento(tipo, corpo.id, corpo.por));
    if (tipo === "resumo") return resp(await rodarResumos());
    if (tipo === "simular") {
      // confere o texto sem mandar nada (uso da auditoria)
      if (corpo.perfil) { const { data: p } = await db.from("perfis").select("id, nome, papel, barbearia_id, ativo").eq("id", corpo.perfil).single(); return resp(await resumoDe(p)); }
      return resp(await avisoAgendamento(corpo.evento, corpo.id, undefined, true));
    }
    if (tipo === "autoteste") {
      // confere a criptografia do push sem mandar nada para fora
      const k = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
      const pub = new Uint8Array(await crypto.subtle.exportKey("raw", k.publicKey));
      const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      const det = await webpush.generateRequestDetails({ endpoint: "https://fcm.googleapis.com/fcm/send/teste", keys: { p256dh: b64(pub), auth: b64(crypto.getRandomValues(new Uint8Array(16))) } }, "oi");
      return resp({ ok: true, bytes: det.body?.length, auth: String(det.headers?.Authorization || "").slice(0, 6) });
    }
    return resp({ erro: "tipo inválido" }, 400);
  } catch (e) {
    console.error(e);
    return resp({ erro: String((e as Error)?.message || e) }, 500);
  }
});
