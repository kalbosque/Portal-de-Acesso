from api_whatsapp import get_evolution_api_endpoints
import requests

base_url, token, resolved = get_evolution_api_endpoints("atual-contabilidade")
print("ENDPOINT:", base_url, resolved)

test_number = "556992580861"  # Lenilson do print do usuario
headers = {"apikey": token, "Content-Type": "application/json"}
try:
    r = requests.post(f"{base_url}/chat/fetchProfilePictureUrl/{resolved}", headers=headers, json={"number": test_number}, timeout=5)
    print("STATUS:", r.status_code)
    print("RESPONSE:", r.text)
except Exception as e:
    print("ERROR:", e)
