# main.py
from fastapi import FastAPI, Depends, HTTPException, Header
from supabase import create_client, Client
import os

SUPABASE_URL = os.environ['SUPABASE_URL']
SUPABASE_KEY = os.environ['SUPABASE_SERVICE_ROLE_KEY']

supabase: Client = create_client(SUPABASE_URL, SUPABASE_KEY)

app = FastAPI()

# Dependency to verify user
def get_current_user(authorization: str = Header(...)):
    if not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Invalid auth header")
    
    token = authorization.split(" ")[1]
    
    user = supabase.auth.get_user(token)
    if user.user is None:
        raise HTTPException(status_code=401, detail="Invalid or expired token")
    
    return user.user

# Protected endpoint
@app.get("/api/user/data")
def get_user_data(current_user = Depends(get_current_user)):
    return {
        "user_id": current_user.id,
        "email": current_user.email
    }
