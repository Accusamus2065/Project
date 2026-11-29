'use strict';

const externalStages = {
 planned:'待预约 / To book', booked:'已预约 / Booked',
 review:'待收报告及验收 / Awaiting report and verification', closed:'已关闭 / Closed'
};
let externalClosed = false;

function externalFacts(order) {
 const fields = [
  ['设备名称 / Equipment',order.equipment],['状态 / Status',externalStages[order.status]],
  ['预约提醒日期 / Booking reminder',order.remind_on],['创建人 / Created by',order.created_by],
  ['创建时间 / Created on',businessTime(order.created)],
  ['预约时间（多伦多）/ Appointment (Toronto)',order.appointment?.replace('T',' ')],
  ['预约登记人 / Booked by',order.booked_by],['预约登记时间 / Booking recorded on',order.booked && businessTime(order.booked)],
  ['到场完成登记人 / Visit recorded by',order.visited_by],['到场完成登记时间 / Visit recorded on',order.visited && businessTime(order.visited)],
  ['第三方报告 / Inspection report',order.report_received?'已确认收到 / Receipt confirmed':'尚未确认收到 / Receipt unconfirmed'],
  ['验收人 / Verified by',order.verified_by],['验收日期 / Verified on',order.verified && businessTime(order.verified)]
 ];
 return '<dl class="repair-facts full">'+fields.filter(([,value])=>value).map(([label,value])=>
  `<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`).join('')+'</dl>';
}

function externalDetail(order,rights) {
 const facts=externalFacts(order);
 const book=rights.work && ['planned','booked'].includes(order.status);
 const visit=rights.work && order.status==='booked';
 const verify=rights.verify && order.status==='review' && order.visitor_recorder!==state.user.id;
 showModal('第三方维护记录 / External service record',facts+
  '<div class="form-actions pm-actions"><button id="print-repair">打印 / PDF</button>'+
  (book?`<button id="external-book">${visit?'更改预约 / Reschedule':'登记预约 / Book visit'}</button>`:'')+
  (visit?'<button class="primary" id="external-visit">登记到场完成 / Record visit</button>':'')+
  (verify?'<button class="primary" id="external-verify">验收 / Verify</button>':'')+'</div>');
 modal.querySelector('#print-repair').onclick=()=>window.print();
 modal.querySelector('#external-book')?.addEventListener('click',()=>{
  modal.close();
  formModal('登记预约 / Book service visit',field('预约时间（多伦多）/ Appointment (Toronto)','appointment',order.appointment || '','datetime-local'),
   'external_book',{id:order.id,previous_appointment:order.appointment});
  modal.querySelector('[type=submit]').textContent='保存预约 / Save appointment';
 });
 modal.querySelector('#external-visit')?.addEventListener('click',()=>{
  modal.close();
  repairForm('登记到场完成 / Record completed visit',facts+'<p class="full">确认第三方已到场并完成检查？ / Has the provider completed the inspection?</p>',
   'external_visit','确认完成 / Confirm visit',order.id);
 });
 modal.querySelector('#external-verify')?.addEventListener('click',()=>{
  modal.close();
  repairForm('收报告并验收 / Verify report receipt',facts+
   '<label class="external-confirm full"><input type="checkbox" name="report_received" value="yes" required><span>我已收到第三方检查报告 / I have received the inspection report</span></label>',
   'external_verify','验收并关闭 / Verify and close',order.id);
 });
}

async function externalMaintenancePage() {
 const canWork=state.user.repair_permissions.repair;
 content(heading('第三方维护 / External maintenance','设备维护和维修 / Equipment maintenance and repair',
  canWork?'<button id="external-new" class="primary">＋ 添加任务 / Schedule service</button>':'')+equipmentTabs()+
  '<section id="external-list" class="card" aria-live="polite">正在读取第三方维护记录…</section>');
 bindEquipmentTabs();
 const panel=document.querySelector('#external-list');
 document.querySelector('#external-new')?.addEventListener('click',()=>{
  repairForm('第三方维护 / Schedule external service',field('设备名称 / Equipment','equipment','','text','maxlength="120"')+
   field('预约提醒日期 / Booking reminder','remind_on',state.business_date,'date'),'external_create','创建任务 / Create');
 });
 try {
  const {orders,permissions,today}=await api('external-maintenance');
  if (!panel.isConnected) return;
  const years=[...new Set([today.slice(0,4),...orders.map(r=>r.remind_on.slice(0,4))])].sort().reverse();
  function draw() {
   const rows=orders.filter(o=>(o.status==='closed')===externalClosed);
   panel.innerHTML='<div class="card-head pm-actions"><div class="purchase-tabs pm-tabs">'+
    [[false,'进行中 / Open'],[true,'已关闭 / Closed']].map(([closed,label])=>`<button data-external-filter="${closed}" aria-pressed="${closed===externalClosed}">${label} · ${orders.filter(o=>(o.status==='closed')===closed).length}</button>`).join('')+
    '</div><div class="pm-actions"><label>提醒年度 / Reminder year<select id="external-year">'+years.map(y=>`<option ${y===today.slice(0,4)?'selected':''}>${y}</option>`).join('')+
    '</select></label><button id="external-print-year">年度记录 / Print year</button></div></div>'+
    (rows.map(o=>`<article class="purchase-row repair-row"><div><small>预约提醒 / Reminder · ${esc(o.remind_on)}</small><h3>${esc(o.equipment)}</h3>${o.appointment?`<span>预约 / Appointment · ${esc(o.appointment.replace('T',' '))}</span>`:''}</div>
     <div><span class="badge ${o.status==='closed'?'recorded':'pending'}">${o.status==='planned' && o.remind_on<today?'预约逾期 / Booking overdue':externalStages[o.status]}</span> <button data-external-order="${o.id}">查看 / View</button></div></article>`).join('') || '<p class="empty">暂无任务 / No records</p>');
  }
  panel.onclick=e=>{
   const b=e.target.closest('button'); if(!b) return;
   if(b.dataset.externalFilter!==undefined){externalClosed=b.dataset.externalFilter==='true';draw();return;}
   if(b.dataset.externalOrder) externalDetail(orders.find(o=>o.id===+b.dataset.externalOrder),permissions);
   if(b.id==='external-print-year'){
    const year=panel.querySelector('#external-year').value;
    const rows=orders.filter(o=>o.remind_on.startsWith(year));
    showModal(year+' 第三方维护 / Annual external service records',
     (rows.map(o=>'<article class="pm-print-task">'+externalFacts(o)+'</article>').join('')||'<p>该年度暂无记录 / No records this year</p>')+
     '<div class="form-actions"><button id="print-repair">打印 / PDF</button></div>');
    modal.querySelector('#print-repair').onclick=()=>window.print();
   }
  };
  draw();
 } catch(error){if(panel.isConnected) panel.textContent=error.message;}
}
