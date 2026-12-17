import {h,icon,addDays,weekday,longDate} from '../lib.js';

const NAMES=['Dom','Lun','Mar','Mer','Gio','Ven','Sab'];
const monthFormat=new Intl.DateTimeFormat('it-IT',{month:'short',timeZone:'UTC'});

// A moving window keeps the DOM small without imposing a booking-date boundary.
export function dateCarousel({onSelect}) {
  let selected=null,start=null,drag=null,suppressClick=false,frame=0;
  const monthLabel=h('span',{class:'agenda-month-label','aria-live':'polite'});
  const strip=h('div',{class:'agenda-date-strip',role:'group','aria-label':'Selezione rapida del giorno'});
  const root=h('div',{class:'agenda-date-carousel'},
    monthLabel,
    h('button',{class:'btn icon',type:'button','aria-label':'Scorri giorni precedenti',onclick:()=>page(-1)},icon('chevL')),
    strip,
    h('button',{class:'btn icon',type:'button','aria-label':'Scorri giorni successivi',onclick:()=>page(1)},icon('chevR')));
  function updateMonth(day) {
    if (!day) return;
    monthLabel.textContent = monthFormat.format(new Date(`${day}T12:00:00Z`)).replace(/\.$/, '').toUpperCase();
  }
  function chip(day) {
    const active=day===selected;
    return h('button',{class:`agenda-day-chip${active?' selected':''}`,type:'button','data-date':day,
      'aria-label':longDate(day),'aria-current':active?'date':null,title:longDate(day),
      onclick:()=>onSelect(day)},
      h('span',{class:'agenda-day-name',text:NAMES[weekday(day)]}),
      h('strong',{text:String(+day.slice(8))}),
      h('span',{class:'agenda-day-month',text:monthFormat.format(new Date(`${day}T12:00:00Z`))}));
  }
  function width(){return strip.children[1].offsetLeft-strip.children[0].offsetLeft;}
  function draw(){strip.replaceChildren(...Array.from({length:85},(_,i)=>chip(addDays(start,i))));}
  function ensureSpace() {
    if(!strip.isConnected||!start)return;
    const step=width(),left=strip.scrollLeft;
    const direction=left<step*14?-1:left+strip.clientWidth>strip.scrollWidth-step*14?1:0;
    if(!direction)return;
    // Rebase by four weeks and compensate exactly so the visible dates don't jump.
    start=addDays(start,direction*28);
    draw();
    strip.scrollLeft=left-direction*28*step;
    if(drag)drag.left-=direction*28*step;
  }
  function page(direction) {
    ensureSpace();
    strip.scrollBy({left:direction*Math.max(width(),strip.clientWidth-width()),behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
  }
  strip.addEventListener('scroll',()=>{
    cancelAnimationFrame(frame);
    frame=requestAnimationFrame(ensureSpace);
  },{passive:true});
  strip.addEventListener('wheel',event=>{
    if(event.ctrlKey||event.shiftKey||Math.abs(event.deltaX)>=Math.abs(event.deltaY))return;
    event.preventDefault();
    ensureSpace();
    strip.scrollLeft+=event.deltaY*(event.deltaMode===1?20:event.deltaMode===2?strip.clientWidth:1);
  },{passive:false});
  // Touch uses native momentum scrolling; mouse users can grab and drag.
  strip.addEventListener('pointerdown',event=>{
    if(event.pointerType!=='mouse'||event.button!==0)return;
    suppressClick=false;
    drag={id:event.pointerId,x:event.clientX,left:strip.scrollLeft,moved:false};
  });
  strip.addEventListener('pointermove',event=>{
    if(!drag||event.pointerId!==drag.id)return;
    if(!drag.moved&&Math.abs(event.clientX-drag.x)<6)return;
    drag.moved=true;
    strip.setPointerCapture(event.pointerId);
    strip.classList.add('dragging');
    strip.scrollLeft=drag.left-(event.clientX-drag.x);
  });
  function endDrag(){
    if(!drag)return;
    suppressClick=drag.moved;
    drag=null;strip.classList.remove('dragging');
  }
  strip.addEventListener('pointerup',endDrag);
  strip.addEventListener('pointercancel',endDrag);
  strip.addEventListener('lostpointercapture',endDrag);
  strip.addEventListener('click',event=>{
    if(suppressClick){event.preventDefault();event.stopImmediatePropagation();suppressClick=false;}
  },true);
  strip.addEventListener('keydown',event=>{
    if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
    event.preventDefault();event.stopPropagation();
    const day=event.target.dataset.date;
    if(!day)return;
    const next=addDays(day,event.key==='ArrowLeft'?-1:event.key==='ArrowRight'?1:event.key==='Home'?-7:7);
    ensureSpace();
    const button=strip.querySelector(`[data-date="${next}"]`);
    button?.focus({preventScroll:true});
    button?.scrollIntoView({block:'nearest',inline:'nearest'});
  });
  return {
    root,
    select(day){
      updateMonth(day);
      if(selected===day)return;
      selected=day;start=addDays(day,-42);draw();
      strip.scrollLeft=42*width()-(strip.clientWidth-width())/2;
    },
    destroy(){cancelAnimationFrame(frame);}
  };
}
