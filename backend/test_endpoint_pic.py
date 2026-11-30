from api_whatsapp import get_contact_profile_picture
import api_whatsapp
from unittest.mock import MagicMock

# Ignora auth apenas para validar a requisição e o cache
api_whatsapp._require_atendimento_access = lambda req: None

req = MagicMock()
try:
    resp = get_contact_profile_picture("556992580861", req, "atual-contabilidade")
    print("1ª chamada (busca e cacheia):")
    print("  STATUS:", resp.status_code)
    print("  CACHE-CONTROL:", resp.headers.get("Cache-Control"))
    print("  CONTENT-TYPE:", resp.media_type)
    print("  BYTES:", len(resp.body))

    resp2 = get_contact_profile_picture("556992580861", req, "atual-contabilidade")
    print("2ª chamada (retorna da memória):")
    print("  STATUS:", resp2.status_code)
    print("  BYTES:", len(resp2.body))
except Exception as e:
    import traceback
    traceback.print_exc()
