/* 用户菜单转轮：与媒体选择器同款交互，长按按钮向下延伸液态玻璃菜单，拖动选择，松手执行 */
export function initMenuWheel({button,items,clickAction='expand',openDelay=180}){
  let open=false,hoverIdx=-1,holdTimer=null,suppressClick=false,lastX=0,lastY=0,rows=[];

  const wrap=document.createElement('span');
  wrap.className='media-picker-wrap';
  button.replaceWith(wrap);
  wrap.appendChild(button);

  function build(){
    button.innerHTML=`<span class="mp-label">${button.dataset.label||''}</span>`+items.map((it,i)=>`<div class="media-wheel-item${it.danger?' danger':''}" role="option" data-i="${i}"><span class="material-icons-round" aria-hidden="true">${it.icon}</span>${it.label}</div>`).join('');
    rows=[...button.querySelectorAll('.media-wheel-item')];
    hoverIdx=-1;
  }
  function setHover(i2){
    const live=[...button.querySelectorAll('.media-wheel-item')];
    if(i2!==hoverIdx){
      hoverIdx=i2;
      live.forEach((r,j)=>r.classList.toggle('hover',j===i2));
    }
  }
  function idxFromY(clientY){
    const live=[...button.querySelectorAll('.media-wheel-item')];
    const rect=live[0]?.getBoundingClientRect();
    if(!rect)return -1;
    const idx=Math.floor((clientY-rect.top)/42);
    if(idx<0)return -1;
    if(idx>=live.length){
      const bottom=rect.top+live.length*42;
      return clientY<=bottom+21?live.length-1:-1;
    }
    return idx;
  }
  function openPanel(){
    if(open)return;
    open=true;suppressClick=true;
    wrap.style.width=wrap.offsetWidth+'px';
    wrap.style.height=wrap.offsetHeight+'px';
    setHover(idxFromY(lastY));
    button.classList.add('wheel-active');
    button.setAttribute('aria-expanded','true');
  }
  function closePanel(){
    open=false;
    suppressClick=false;
    hoverIdx=-1;
    wrap.style.width='';
    wrap.style.height='';
    button.classList.remove('wheel-active');
    button.removeAttribute('aria-expanded');
  }
  function commit(){
    const i2=hoverIdx;
    const live=[...button.querySelectorAll('.media-wheel-item')];
    closePanel();
    if(i2>=0&&items[i2])items[i2].run();
  }

  button.style.touchAction='none';
  button.addEventListener('pointerdown',e=>{
    if(e.button!==0&&e.pointerType==='mouse')return;
    e.preventDefault();
    lastX=e.clientX;lastY=e.clientY;
    try{button.setPointerCapture(e.pointerId)}catch{}
    clearTimeout(holdTimer);
    holdTimer=setTimeout(openPanel,openDelay);
  });
  button.addEventListener('pointermove',e=>{
    lastX=e.clientX;lastY=e.clientY;
    if(!open)return;
    setHover(idxFromY(e.clientY));
  });
  function finish(){
    clearTimeout(holdTimer);
    if(open)commit();
  }
  button.addEventListener('pointerup',finish);
  button.addEventListener('pointercancel',finish);
  button.addEventListener('click',()=>{
    if(suppressClick){suppressClick=false;return;}
    if(open)return;
    if(clickAction==='expand')openPanel();
    else clickAction();
  });
  document.addEventListener('click',e=>{
    if(open&&!e.composedPath().includes(button))closePanel();
  });
  build();
  return {build,items};
}
