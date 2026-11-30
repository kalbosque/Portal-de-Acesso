from database import engine
from sqlmodel import Session, select
from models import Chamado

with Session(engine) as s:
    c = s.get(Chamado, 281)
    if c:
        cols = [col.name for col in Chamado.__table__.columns]
        for col in cols:
            print(f"  {col}: {getattr(c, col)}")
    else:
        print("Chamado 281 not found")
