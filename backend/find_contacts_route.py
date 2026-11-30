with open("/app/api_whatsapp.py", encoding="utf-8") as f:
    for idx, l in enumerate(f, 1):
        if '/contacts' in l and 'router' in l:
            print(f"{idx}: {l.strip()}")
