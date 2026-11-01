/* 媒体库选择器：长按时按钮向下延伸液态玻璃，按钮本身即当前库（顶部不变），下方仅延伸其余选项，放大镜气泡预览，松手选中 */
export function initMediaWheel({button,libs,getMedia,setMedia,goHome,onOpen}){
  const order=Object.keys(libs);
  let open=false,hoverIdx=-1,holdTimer=null,suppressClick=false,lastX=0,lastY=0,labelKey='',rows=[];
  const wrap=button.parentElement;

  const labelHTML=key=>{
    const m=libs[key];
    return `<span class="mp-label"><span class="material-icons-round" aria-hidden="true">${m.icon}</span>${m.name}<span class="mp-hint material-icons-round" aria-hidden="true">swap_vert</span></span>`;
  };
  const loupeHTML=``;

  function build(){
    labelKey=getMedia();
    button.innerHTML=labelHTML(labelKey)+order.map(k=>`<div class="media-wheel-item${k===labelKey?' current':''}" role="option" data-k="${k}"><span class="material-icons-round" aria-hidden="true">${libs[k].icon}</span>${libs[k].name}</div>`).join('');
    rows=[...button.querySelectorAll('.media-wheel-item')];
    hoverIdx=-1;
    button.setAttribute('aria-label','媒体库：'+libs[labelKey].name+'（短按进入，长按拖动选择）');
  }
  function label(){build();}

  function setHover(i2){
    if(i2!==hoverIdx){
      hoverIdx=i2;
      rows.forEach((r,j)=>r.classList.toggle('hover',j===i2));
    }
  }
  function idxFromY(clientY){
    const rect=rows[0]?.getBoundingClientRect();
    if(!rect)return -1;
    const idx=Math.floor((clientY-rect.top)/42);
    return idx>=0&&idx<rows.length?idx:-1;
  }
  function openPanel(){
    if(open)return;
    open=true;suppressClick=true;
    if(onOpen)onOpen();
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
    const key=i2>=0?rows[i2].dataset.k:null;
    closePanel();
    if(key&&key!==getMedia())setMedia(key);
  }

  button.style.touchAction='none';
  button.addEventListener('pointerdown',e=>{
    if(e.button!==0&&e.pointerType==='mouse')return;
    e.preventDefault();
    lastX=e.clientX;lastY=e.clientY;
    try{button.setPointerCapture(e.pointerId)}catch{}
    clearTimeout(holdTimer);
    holdTimer=setTimeout(openPanel,280);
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
    goHome();
  });
  document.addEventListener('click',e=>{
    if(open&&!e.composedPath().includes(button))closePanel();
  });
  build();
  return {label};
}
