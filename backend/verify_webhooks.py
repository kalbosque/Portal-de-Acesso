import requests
from api_whatsapp import get_whatsapp_instances, get_evolution_api_endpoints

instances, _ = get_whatsapp_instances()
for inst in instances:
    name = inst["instanceName"]
    base_url, token, _ = get_evolution_api_endpoints(name)
    r = requests.get(f"{base_url}/webhook/find/{name}", headers={"apikey": token})
    data = r.json()
    url = data.get("url", "N/A")
    print(f"{name}: {url}")
