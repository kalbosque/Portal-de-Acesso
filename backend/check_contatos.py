from database import engine
from sqlalchemy import text

with engine.begin() as conn:
    cols = conn.execute(text("SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'contatos_whatsapp'")).fetchall()
    print("COLS:", cols)
