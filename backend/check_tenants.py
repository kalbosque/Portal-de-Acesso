from database import engine
from sqlmodel import Session, select, text

with Session(engine) as s:
    # Check empresas_atendimento
    rows = s.exec(text("SELECT id, nome, logo_url FROM empresas_atendimento ORDER BY id")).all()
    print("=== Empresas de Atendimento ===")
    for r in rows:
        print(f"  ID: {r[0]}, Nome: {r[1]}, Logo: {r[2]}")
    
    # Check instancias_whatsapp_tenant
    try:
        inst_rows = s.exec(text("SELECT id, instance_name, empresa_atendimento_id FROM instancias_whatsapp_tenant ORDER BY id")).all()
        print("\n=== Instancias WhatsApp Tenant ===")
        for r in inst_rows:
            print(f"  ID: {r[0]}, Instance: {r[1]}, Empresa: {r[2]}")
    except Exception as e:
        print(f"\ninstancias_whatsapp_tenant error: {e}")
    
    # Check usuarios_empresas_atendimento
    try:
        user_rows = s.exec(text("SELECT uea.usuario_id, u.nome, uea.empresa_atendimento_id, uea.papel, uea.ativo FROM usuarios_empresas_atendimento uea JOIN usuarios u ON u.id = uea.usuario_id ORDER BY uea.empresa_atendimento_id")).all()
        print("\n=== Usuarios x Empresas ===")
        for r in user_rows:
            print(f"  UserID: {r[0]}, Nome: {r[1]}, Empresa: {r[2]}, Papel: {r[3]}, Ativo: {r[4]}")
    except Exception as e:
        print(f"\nusuarios_empresas_atendimento error: {e}")

    # Check the logged-in user
    try:
        users = s.exec(text("SELECT id, nome, username, role FROM usuarios WHERE nome ILIKE '%portal%' OR nome ILIKE '%jose%' OR nome ILIKE '%kalb%' OR nome ILIKE '%atual%'")).all()
        print("\n=== Usuarios relevantes ===")
        for r in users:
            print(f"  ID: {r[0]}, Nome: {r[1]}, Username: {r[2]}, Role: {r[3]}")
    except Exception as e:
        print(f"\nUsuarios error: {e}")
