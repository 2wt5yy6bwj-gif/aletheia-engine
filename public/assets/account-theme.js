(() => {
  const base = 'aletheia_philosophy_state_v1';
  function read(key) {
    try {
      return JSON.parse(localStorage.getItem(key));
    } catch {
      return null;
    }
  }

  function apply() {
    const theme = read(base + ':theme') ?? read(base)?.theme;
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }
  apply();
  window.addEventListener('pageshow',event=>{if(event.persisted)apply();});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)apply();});
  window.addEventListener('storage', event => {
    if (!event.key || event.key === base || event.key === base + ':theme') apply();
  });
})();
