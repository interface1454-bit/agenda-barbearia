# Agenda Barbearia

Agenda online para barbearias e salões: o cliente marca horário pelo link, o barbeiro vê a agenda no celular e confirma pelo WhatsApp.

- Site: GitHub Pages (`index.html`)
- Dados: Supabase (projeto `agenda-barbearia`)
- Página pública de uma barbearia: `?b=<link-da-barbearia>`
- Usuários são criados pela Edge Function `admin-usuarios` (a chave secreta fica só no Supabase, nunca no código).
