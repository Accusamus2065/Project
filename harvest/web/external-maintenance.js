'use strict';

const externalStages = {
 planned:'待预约 / To book', booked:'已预约 / Booked',
 review:'待收报告及验收 / Awaiting report and verification', closed:'已关闭 / Closed'
};
let externalClosed = false;

function externalSections(order,lang) {
 return [['服务任务 / Service request',[
  ['设备名称 / Equipment',order.equipment],['状态 / Status',reviewStatus(order,externalStages,lang)],
  ['预约提醒日期 / Booking reminder',order.remind_on],['创建人 / Created by',order.created_by],
  ['创建时间 / Created on',businessTime(order.created)],
  ]],['预约与到场 / Appointment and visit',[
  ['预约时间（多伦多）/ Appointment (Toronto)',order.appointment?.replace('T',' ')],
  ['预约登记人 / Booked by',order.booked_by],['预约登记时间 / Booking recorded on',order.booked && businessTime(order.booked)],
  ['到场完成登记人 / Visit recorded by',order.visited_by],['到场完成登记时间 / Visit recorded on',order.visited && businessTime(order.visited)],
  ]],['报告与验收 / Report and verification',[
  ['第三方报告 / Inspection report',reportChoice(order.report_received?'已确认收到 / Receipt confirmed':'尚未确认收到 / Receipt unconfirmed',lang)],
  ['验收人 / Verified by',order.verified_by],['验收日期 / Verified on',order.verified && businessTime(order.verified)]
 ]]];
}
function externalDocument(rows,lang,title) {
 return workOrderDocument(rows,lang,title,externalSections);
}
function externalFacts(order) {
 return equipmentFacts(externalSections(order,'zh').flatMap(([,fields])=>fields),'zh');
}

function externalDetail(order,rights) {
 const facts=externalFacts(order)+serviceHistory(order);
 const visitLabel=order.review_owner?'登记返工':'登记到场完成';
 const book=rights.work && !order.visitor_recorder && ['planned','booked'].includes(order.status);
 const visit=rights.work && (!order.work_owner || order.work_owner===state.user.id) && order.status==='booked';
 const verify=mayReview(order,order.visitor_recorder,rights.verify);
 showModal('第三方维护记录',facts+
  '<div class="form-actions pm-actions"><button id="print-repair">导出文档</button>'+
  transferButton(order)+(book?`<button id="external-book" class="${visit?'':'primary'}">${visit?'更改预约':'登记预约'}</button>`:'')+
  (visit?`<button class="primary" id="external-visit">${visitLabel}</button>`:'')+
  rejectButton(verify)+(verify?'<button class="primary" id="external-verify">验收</button>':'')+'</div>');
 modal.querySelector('#print-repair').onclick=()=>equipmentExport('第三方维护记录 / External service record',[order],externalDocument);
 bindReject(order,'external_reject');
 bindTransfer(order,'external');
 modal.querySelector('#external-book')?.addEventListener('click',()=>{
  modal.close();
  formModal('登记预约',field('预约时间（多伦多）','appointment',order.appointment || '','datetime-local'),
   'external_book',{id:order.id,previous_appointment:order.appointment});
  modal.querySelector('[type=submit]').textContent='保存预约';
 });
 modal.querySelector('#external-visit')?.addEventListener('click',()=>{
  modal.close();
  serviceForm(order,visitLabel,facts+pmArea('完成说明','note','',!!order.review_owner)+'<p class="full">确认第三方已到场并完成检查？</p>',
   'external_visit','确认完成');
 });
 modal.querySelector('#external-verify')?.addEventListener('click',()=>{
  modal.close();
  serviceForm(order,'收报告并验收',facts+
   '<label class="external-confirm full"><input type="checkbox" name="report_received" value="yes" required><span>我已收到第三方检查报告</span></label>',
   'external_verify','验收并关闭');
 });
}

async function externalMaintenancePage() {
 const canWork=state.user.repair_permissions.repair;
 equipmentPage('第三方维护',canWork?'<button id="external-new" class="primary">＋ 新建任务</button>':'','external-list');
 const panel=document.querySelector('#external-list');
 document.querySelector('#external-new')?.addEventListener('click',event=>chooseEquipment(event.currentTarget,rows=>{
  repairForm('第三方维护',equipmentSelect(rows)+
   field('预约提醒日期','remind_on',state.business_date,'date'),'external_create','创建任务');
 }));
 try {
  const {orders,permissions,today}=await api('external-maintenance');
  if (!panel.isConnected) return;
  const years=[...new Set([today.slice(0,4),...orders.map(r=>r.remind_on.slice(0,4))])].sort().reverse();
  let selectedYear=today.slice(0,4);
  panel.onchange=e=>{if(e.target.id==='external-year') selectedYear=e.target.value;};
  function draw() {
   const rows=orders.filter(o=>(o.status==='closed')===externalClosed);
   const filters=[[false,'进行中'],[true,'已关闭']].map(([closed,label])=>`<button data-external-filter="${closed}" aria-pressed="${closed===externalClosed}">${label} · ${orders.filter(o=>(o.status==='closed')===closed).length}</button>`).join('');
   panel.innerHTML=equipmentToolbar('服务任务',filters,yearTools('external-year',years,selectedYear,'<button id="external-print-year">导出年度记录</button>'))+
    equipmentList(['设备 / 申请人','预约安排'],rows.map(o=>{
     const late=o.status==='planned' && o.remind_on<today;
     return equipmentRecord(o.equipment,o.created_by,
      [o.appointment?'预约 '+o.appointment.replace('T',' '):'尚未预约','提醒日期 '+o.remind_on,handoffAssignee(o)],
      late?'预约逾期':reviewStatus(o,externalStages),`<button data-external-order="${o.id}">查看</button>`,
      late?'pm-late':equipmentStatusTone(o));
    }),'暂无任务');
   enhanceLotPickers(panel);
  }
  panel.onclick=e=>{
   const b=e.target.closest('button'); if(!b) return;
   if(b.dataset.externalFilter!==undefined){externalClosed=b.dataset.externalFilter==='true';draw();return;}
   if(b.dataset.externalOrder) externalDetail(orders.find(o=>o.id===+b.dataset.externalOrder),permissions);
   if(b.id==='external-print-year'){
    const year=panel.querySelector('#external-year').value;
    const rows=orders.filter(o=>o.remind_on.startsWith(year));
    equipmentExport('年度第三方维护记录 / Annual external service records',rows,externalDocument,year);
   }
  };
  draw();
 } catch(error){if(panel.isConnected) panel.textContent=error.message;}
}
