import requests
from api_whatsapp import get_evolution_api_endpoints, get_whatsapp_instances

instances, _ = get_whatsapp_instances()
for item in instances:
    inst_name = item["instanceName"]
    base_url, token, resolved = get_evolution_api_endpoints(inst_name)
    print(f"\n--- Instância: {inst_name} (resolved: {resolved}) ---")
    headers = {"apikey": token} if token else {}
    try:
        r = requests.get(f"{base_url}/webhook/find/{resolved}", headers=headers, timeout=5)
        print("WEBHOOK CONFIG STATUS:", r.status_code)
        print("WEBHOOK CONFIG:", r.text)
    except Exception as e:
        print("ERROR:", e)
