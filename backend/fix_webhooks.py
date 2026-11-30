"""Fix webhook URLs to use internal Docker network and verify."""
import requests
import json
from api_whatsapp import get_whatsapp_instances, get_evolution_api_endpoints

INTERNAL_WEBHOOK_URL = "http://web:8000/api/whatsapp/webhook"

instances, _ = get_whatsapp_instances()
for inst in instances:
    name = inst["instanceName"]
    base_url, token, _ = get_evolution_api_endpoints(name)
    
    # Get current webhook
    r = requests.get(f"{base_url}/webhook/find/{name}", headers={"apikey": token})
    current = r.json()
    current_url = current.get("url", "")
    print(f"\n[{name}] URL atual: {current_url}")
    
    if current_url == INTERNAL_WEBHOOK_URL:
        print(f"[{name}] Já está correto!")
        continue
    
    # Update webhook to internal Docker URL
    payload = {
        "url": INTERNAL_WEBHOOK_URL,
        "enabled": True,
        "webhookByEvents": False,
        "webhookBase64": True,
        "events": [
            "MESSAGES_UPSERT",
            "MESSAGES_UPDATE", 
            "CONNECTION_UPDATE",
            "PRESENCE_UPDATE"
        ]
    }
    
    r2 = requests.put(
        f"{base_url}/webhook/set/{name}",
        headers={"apikey": token, "Content-Type": "application/json"},
        json=payload
    )
    print(f"[{name}] Atualização: {r2.status_code} {r2.text}")
    
    # Verify
    r3 = requests.get(f"{base_url}/webhook/find/{name}", headers={"apikey": token})
    new_url = r3.json().get("url", "")
    print(f"[{name}] Nova URL: {new_url}")
    if new_url == INTERNAL_WEBHOOK_URL:
        print(f"[{name}] ✅ Webhook corrigido com sucesso!")
    else:
        print(f"[{name}] ❌ FALHA ao corrigir webhook!")
