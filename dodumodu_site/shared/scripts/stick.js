/* stick.js: the site header [data-stick] IS the sticky bar — toggles .is-on (position:fixed
   pin, see sticky.css) [data-stick-show-px] before the intro-end marker ([data-stick-sentinel], else #benefits) and off [data-stick-hide-px]
   before #order-form. Single header in the markup; nothing is cloned. */
(function(){
  try{
  var b=document.querySelector('[data-stick]');
  if(!b||b.getAttribute('data-stick-ready'))return;
  b.setAttribute('data-stick-ready','1');
  var H=document.querySelector(b.getAttribute('data-stick-hide')||''),p=+b.getAttribute('data-stick-hide-px')||50;
  if(p<0||p>400)p=50;
  var S=+b.getAttribute('data-stick-show')||100;
  if(S<0||S>400)S=100;
  var a=document.querySelector('[data-stick-sentinel]')||document.getElementById('benefits'),shown=false,q=false,ok=false,hh=-1,dk=false,done=false;
  /* ONE path: scroll, resize, load, pageshow and the observers all call t(), which books at most one read() per frame. */
  function read(){
    try{q=false;var r,near,hidden;
    near=a?a.getBoundingClientRect().top<S:false;
    hidden=false;
    if(H){r=H.getBoundingClientRect();hidden=r.top<innerHeight-p&&r.bottom>0;}
    var n=near&&!hidden;
    /* The bar's height is measured once per pin (and again after a resize), never per frame, and only written when it changed. */
    if(!n)ok=false;
    else if(!ok){var h=b.offsetHeight;if(h!==hh){hh=h;document.documentElement.style.setProperty('--stick-h',h+'px');}ok=shown;}
    /* the phone-only bottom button rides the same state, but also rests once the order form has scrolled past */
    dk=H?H.getBoundingClientRect().bottom<=0:false;if(dk!==done){done=dk;document.body.classList.toggle('dock-off',dk);}
    if(n!==shown){shown=n;b.classList.toggle('is-on',n);document.body.classList.toggle('stick-on',n);if(n)t();}
    }catch(e){}
  }
  function t(){if(!q){q=true;(requestAnimationFrame||setTimeout)(read);}}
  addEventListener('scroll',t,{passive:true});
  addEventListener('resize',function(){ok=false;t();},{passive:true});
  if('IntersectionObserver'in window){
    var w=function(){t();setTimeout(t,60);};
    if(a)new IntersectionObserver(w,{rootMargin:'0px 0px -'+S+'px 0px'}).observe(a);
    if(H)new IntersectionObserver(w,{rootMargin:'0px 0px -'+p+'px 0px'}).observe(H);
  }
  ['load','pageshow'].forEach(e=>addEventListener(e,()=>setTimeout(t,100)));
  }catch(e){}
})();
