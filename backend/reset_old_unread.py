from database import engine
from sqlalchemy import text

with engine.begin() as conn:
    res = conn.execute(text("""
        UPDATE chamados
        SET unread_admin = 0
        WHERE id IN (275, 276, 278, 279)
    """))
    print(f"Atualizado unread_admin para 0 em {res.rowcount} chamados.")
