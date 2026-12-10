// STELLAR NYX 3.0 — Theme Manager
// Safety: always make page visible at the earliest possible moment
try { document.body.style.opacity = '1'; } catch(_) {}

(function(){
  var saved = localStorage.getItem('stellar-theme') || 'dark';
  document.documentElement.setAttribute('data-theme', saved);
  window.StellarTheme = {
    get: function(){ return saved; },
    toggle: function(){
      saved = saved === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', saved);
      localStorage.setItem('stellar-theme', saved);
    },
    set: function(t){
      saved = t;
      document.documentElement.setAttribute('data-theme', saved);
      localStorage.setItem('stellar-theme', saved);
    }
  };
})();
