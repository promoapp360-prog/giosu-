import {h,localParts,toMin,fmtTime} from '../lib.js';
export function processingGaps(it,windows,minS,ppm,onChoose){
  const a=it.a;
  return windows.filter(w=>w.appointment_id===a.id&&w.staff_id===a.staff_id).map(w=>{
    const from=localParts(w.starts_at),to=localParts(w.ends_at);
    const minutes=(new Date(w.ends_at)-new Date(w.starts_at))/60000;
    return h('button',{type:'button',class:'processing-gap','data-window-start':from.time,'data-window-end':to.time,
      title:`Posa – libero · ${fmtTime(w.starts_at)}–${fmtTime(w.ends_at)} · ${minutes} min`,
      'aria-label':`Posa – libero, dalle ${from.time} alle ${to.time}. Crea un appuntamento entro le ${to.time}`,
      style:{top:`${(toMin(from.time)-minS)*ppm}px`,height:`${Math.max(1,minutes*ppm-2)}px`,
        left:`calc(${it.lane/it.lanes*100}% + 3px)`,width:`calc(${100/it.lanes}% - 6px)`},
      onpointerdown:e=>e.stopPropagation(),onclick:e=>{
        e.preventDefault();e.stopPropagation();onChoose({date:from.date,time:from.time,staff_id:w.staff_id,processing_window:{date:from.date,start:from.time,end:to.time}},e);
      }},'Posa – libero');
  });
}
