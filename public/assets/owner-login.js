'use strict';
const ownerLogin=document.getElementById('owner-login');
ownerLogin.addEventListener('submit',async event=>{
  event.preventDefault();
  const status=document.getElementById('owner-login-status'), button=ownerLogin.querySelector('button');
  button.disabled=true;status.textContent='正在登录…';
  try{
    const r=await fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:ownerLogin.elements.password.value}),credentials:'same-origin'});
    ownerLogin.reset();
    if(!r.ok){const result=await r.json().catch(()=>null);throw new Error(result?.error||'登录失败。');}
    location.replace(location.hostname==='aletheia-mind.pages.dev'&&new URLSearchParams(location.search).get('salon')==='1'?'/studio/salon/':'/studio');
  }catch(error){status.textContent=error.message;button.disabled=false;}
});
