import os

path = "/app/templates/atendimento_whatsapp.html" if os.path.exists("/app/templates/atendimento_whatsapp.html") else "backend/templates/atendimento_whatsapp.html"
with open(path, "r", encoding="utf-8") as f:
    for idx, line in enumerate(f, 1):
        if 'chat-main-header' in line or 'chat-header-name' in line or 'chat-header-phone' in line:
            print(f"{idx}: {line.strip()}")
