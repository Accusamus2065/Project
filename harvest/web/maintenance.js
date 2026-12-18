'use strict';
const pmUnits = {days:'天 / days',weeks:'周 / weeks',months:'月 / months'};
const pmStatus = {open:'待维护 / Due',review:'待验收 / Awaiting verification',closed:'已关闭 / Closed'};
let pmView = 'tasks';

function pmArea(label,name,value='',required=false) {
 return `<label class="full purchase-specs">${label}<textarea rows="3" name="${name}" maxlength="1500" ${required?'required':''}>${esc(value)}</textarea></label>`;
}
function pmEquipmentForm(e={}) {
 repairForm(e.id?'编辑设备':'新建设备',
  field('设备名称','name',e.name,'text','maxlength="120" placeholder="例如：一号空压机"')+
  `<div class="category-field"><label for="pm-category">设备类别</label><input id="pm-category" name="category" required maxlength="120" autocomplete="off" placeholder="例如：空压机" value="${esc(e.category)}"></div>`+
  `<label class="full">型号（选填）<input name="model" maxlength="120" placeholder="例如：YH-10ZV" value="${esc(e.model)}"></label>`+
  `<label class="full purchase-specs">用途说明（选填）<textarea rows="3" name="description" maxlength="1500" placeholder="例如：为包装线供气">${esc(e.description)}</textarea></label>`,
  'pm_equipment','保存',e.id);
 const input=modal.querySelector('#pm-category');
 attachTextSuggestions(input,'pm-category-options',async ()=>{
  const equipment=await api('equipment');
  return [...new Set(equipment.map(row=>row.category))].sort((a,b)=>a.localeCompare(b,'zh'));
 },(category,query)=>category.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
 if(!e.id) input.focus();
}
function equipmentSelect(rows) {
 const options=rows.filter(e=>!e.retired).map(e=>
  `<option value="${e.id}">${esc([e.name,e.model,e.category].filter(Boolean).join(' · '))} (#${e.id})</option>`);
 return '<label class="full">设备<select required name="equipment_id"><option value="">选择在用设备</option>'+options.join('')+'</select></label>';
}
async function chooseEquipment(button,openForm) {
 button.disabled=true;
 try {
  const rows=(await api('equipment')).filter(e=>!e.retired);
  if(!button.isConnected) return;
  if(!rows.length){
   showModal('暂无在用设备',state.user.role==='manager'?
    '<p>请先在设备管理中添加或重新启用设备。</p><div class="form-actions"><button class="primary" id="open-registry">设备管理</button></div>':
    '<p>请联系经理添加或重新启用设备。</p>');
   modal.querySelector('#open-registry')?.addEventListener('click',()=>{modal.close();equipmentSection='registry';repairsPage();});
   return;
  }
  openForm(rows);
 } catch(error){notify(error.message);}
 finally {button.disabled=false;}
}

let registryRetired=false;
async function equipmentRegistryPage() {
 equipmentPage('设备管理','<button class="primary" data-pm-new>＋ 新建设备</button>','equipment-registry','data-registry-print');
 const panel=document.querySelector('#equipment-registry');
 const addButton=document.querySelector('[data-pm-new]');
 addButton.disabled=true;
 try {
  const equipment=await api('equipment');
  if(!panel.isConnected) return;
  const count=equipment.filter(e=>!e.retired).length;
  const filters=[['在用',count],['已停用',equipment.length-count]].map(([label,n],i)=>
   `<button data-retired="${i}" aria-pressed="${registryRetired===!!i}">${label} · ${n}</button>`).join('');
  panel.innerHTML=equipmentToolbar('设备档案',filters,'<input type="search" id="registry-search" autocomplete="off" aria-label="查找设备" placeholder="搜索名称、型号或类别">')+
   '<div class="registry-rows"></div>';
  const search=panel.querySelector('#registry-search');
  function draw(){
   const query=search.value.trim().toLocaleLowerCase();
   const rows=equipment.filter(e=>!!e.retired===registryRetired && [e.name,e.model,e.category].some(v=>v.toLocaleLowerCase().includes(query)));
   bindEquipmentExport(panel,()=>equipmentTableExport('设备档案 / Equipment register',rows,[
    ['设备编号 / Equipment ID',e=>e.id],['名称 / Name',e=>e.name],['类别 / Category',e=>e.category],
    ['型号 / Model',e=>e.model],['用途 / Description',e=>e.description],
    ['状态 / Status',(e,lang)=>reportChoice(e.retired?'已停用 / Inactive':'在用 / Active',lang)]]));
   panel.querySelector('.registry-rows').innerHTML=rows.map(e=>
    `<article class="pm-asset"><header><div><h3>${esc(e.name)}</h3><small>${esc([e.category,e.model,'#'+e.id].filter(Boolean).join(' · '))}</small></div><div class="asset-settings">
    ${e.retired?`<button data-pm-restore="${e.id}">重新启用</button>`:`<button data-pm-edit="${e.id}">编辑</button><button data-pm-retire="${e.id}">停用</button>`}</div></header>${e.description?`<p>${esc(e.description)}</p>`:''}</article>`).join('')||
    `<p class="empty">${query?'没有匹配的设备':registryRetired?'暂无已停用设备':'暂无在用设备'}</p>`;
   panel.querySelectorAll('[data-retired]').forEach(b=>b.setAttribute('aria-pressed',String(!!Number(b.dataset.retired)===registryRetired)));
  }
  addButton.disabled=false;
  addButton.onclick=()=>{registryRetired=false;search.value='';draw();pmEquipmentForm();};
  search.oninput=draw;
  panel.onclick=event=>{
   const b=event.target.closest('button');if(!b)return;
   const d=b.dataset;
   if(d.retired!==undefined){registryRetired=d.retired==='1';draw();return;}
   const asset=equipment.find(e=>e.id===Number(d.pmEdit||d.pmRetire||d.pmRestore));
   if(!asset)return;
   if(d.pmEdit)return pmEquipmentForm(asset);
   if(d.pmRestore)return repairForm('重新启用设备',`<p class="full">${esc(asset.name)} · 恢复原维护计划，跳过停用期间的排期。</p>`,'pm_restore','确认启用',asset.id);
   if(d.pmRetire)return repairForm('停用设备',`<p class="full">${esc(asset.name)} · 停用后无法在新单中选择，已生成的任务和历史记录保留。</p>`,'pm_retire','确认停用',asset.id);
  };
  draw();
 } catch(error){if(panel.isConnected)panel.textContent=error.message;}
}
function pmPlanForm(e,p={},today,choices=[]) {
 repairForm('维护计划',
  (e?`<p class="full">${esc(e.name)} · ${esc(e.model)}</p><input type="hidden" name="equipment_id" value="${e.id}">`:equipmentSelect(choices))+
  pmArea('维护内容','content',p.content,true)+
  field('下次计划日期','next_due',p.next_due || today,'date')+
  `<fieldset class="pm-cycle"><legend>维护周期</legend><div class="pm-cycle-controls">
    <label for="pm-interval">每隔</label><input id="pm-interval" name="interval" type="number" min="1" max="365" step="1" required value="${esc(p.interval || 1)}">
    <select name="unit" aria-label="周期单位">${Object.entries(pmUnits).map(([k,v])=>`<option value="${k}" ${(p.unit||'weeks')===k?'selected':''}>${reportChoice(v)}</option>`).join('')}</select></div></fieldset>`,
  'pm_plan','保存计划',p.id);
}
function pmTaskFacts(t,lang="zh") {
 const pairs=[['类别 / Category',t.category],['型号 / Model',t.model],
  ['用途 / Description',t.description],['原计划日期 / Scheduled date',t.due],
  ['原定周期 / Planned interval',t.interval+' '+reportChoice(pmUnits[t.unit],lang)],
  ['执行人 / Completed by',t.worked_by],['完成时间 / Completed on',t.worked && businessTime(t.worked)],
  ['完成备注 / Work notes',t.work_note],['检查人 / Verified by',t.verified_by],
  ['验收时间 / Verified on',t.verified && businessTime(t.verified)],
  ['频率评估 / Frequency review',t.frequency && reportChoice(t.frequency==='ok'?'合理 / Suitable':'需调整 / Adjust',lang)],
  ['验收备注 / Verification notes',t.verify_note]];
 return equipmentFacts(pairs,lang);
}
function pmIntervalLabel(task,lang) {
 const unit=reportChoice(pmUnits[task.unit],lang);
 return task.interval+' '+(lang==='en' && Number(task.interval)===1?unit.replace(/s$/,''):unit);
}

function pmDocument(rows,lang,title) {
 const text=label=>reportChoice(label,lang);
 return workOrderDocument(rows,lang,title,t=>{
  const submit=t.history?.findLast(h=>h.kind==='submit');
  const pass=t.history?.findLast(h=>h.kind==='pass');
  const workLogged=loggedAction(submit,t.worked_by,t.worked);
  const verified=loggedAction(pass,t.verified_by,t.verified);
  return [
   ['维护任务 / Maintenance task',[
    ['状态 / Status',reviewStatus(t,pmStatus,lang)],['计划日期 / Scheduled date',t.due],
    ['类别 / Category',t.category],['型号 / Model',t.model],
    ['计划周期 / Interval',pmIntervalLabel(t,lang)],
    [pmDeadlineLabel(t),t.submission_deadline],
    ['用途 / Description',t.description,true],['维护内容 / Work',t.content,true]]],
   ['完成与检查 / Completion and inspection',[
    ['执行人 / Completed by',!workLogged?t.worked_by:null],['完成时间 / Completed on',!workLogged && t.worked?businessTime(t.worked):null],
    ['完成备注 / Work notes',submit?.note===t.work_note?null:t.work_note,true],
    ['检查人 / Verified by',!verified?t.verified_by:null],['验收时间 / Verified on',!verified && t.verified?businessTime(t.verified):null],
    ['频率评估 / Frequency review',t.frequency && !pass?.note?.startsWith(t.frequency==='ok'?'频率合理':'频率需调整')?text(t.frequency==='ok'?'合理 / Suitable':'需调整 / Adjust'):null],
    ['验收备注 / Verification notes',t.verify_note && !pass?.note?.endsWith(' · '+t.verify_note)?t.verify_note:null,true]]]
  ];
 });
}

// Annual sheets use the scheduled quarter. Actual completion and verification retain their dates.
function pmScheduledQuarter(task) {
 return Math.ceil(Number(task.due.slice(5,7))/3);
}
function pmQuarterDocument(rows,lang,title,year) {
 const text=label=>reportChoice(label,lang);
 const monthLabel=month=>lang==='en'
  ? ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][month-1] : month+'月';
 const shortDate=new Intl.DateTimeFormat('en-US',{timeZone:'America/Toronto',month:'2-digit',day:'2-digit'});
 const signed=(who,when)=>{
  const date=when?shortDate.format(new Date(when)):'';
  const name=who?`<div class="schedule-signer"><span>${esc(who)}</span></div>`:'';
  return date+name;
 };
 const columns=['类别 / Category','型号及名称 / Model and name','用途说明 / Description',
  '维护内容 / Preventive maintenance','计划安排 / Planned schedule'];
 const phases=['计划 / Plan','完成 / Done','检查 / Check'];
 const cell=value=>`<td>${esc(value)}</td>`;
 if(!rows.length) return '';
 const q=pmScheduledQuarter(rows[0]);
 const tasks=[...rows].sort((a,b)=>a.category.localeCompare(b.category) ||
  a.equipment.localeCompare(b.equipment) || a.due.localeCompare(b.due));
 const months=[q*3-2,q*3-1,q*3];
 const head=columns.map(c=>`<th rowspan="2" scope="col">${text(c)}</th>`).join('')+
  months.map(m=>`<th colspan="3" scope="colgroup">${monthLabel(m)}</th>`).join('');
 const sub=months.map(()=>phases.map(c=>`<th scope="col">${text(c)}</th>`).join('')).join('');
 const categorySizes=new Map();
 for(const task of tasks) categorySizes.set(task.category,(categorySizes.get(task.category)||0)+1);
 const body=tasks.map((t,index)=>{
  const month=Number(t.due.slice(5,7));
  const events=[esc(t.due.slice(5).replace('-','/')),signed(t.worked_by,t.worked),signed(t.verified_by,t.verified)];
  const timeline=months.map(m=>events.map(value=>
   `<td class="schedule-event">${m===month?value:''}</td>`).join('')).join('');
  const notes=[text('状态 / Status')+' · '+reviewStatus(t,pmStatus,lang),t.work_note,t.frequency &&
   text(t.frequency==='ok'?'频率合理 / Frequency suitable':'频率需调整 / Adjust frequency'),t.verify_note].filter(Boolean);
  const plan=pmIntervalLabel(t,lang);
  const category=index && tasks[index-1].category===t.category ? '' :
   `<td rowspan="${categorySizes.get(t.category)}">${esc(t.category)}</td>`;
  const details=[[t.model,t.equipment].filter(Boolean).join('\n'),t.description,t.content].map(cell).join('');
  return `<tr>${category}${details}<td data-bilingual="en">${esc(plan)}</td>${timeline}<td data-bilingual="zh">${esc(notes.join('\n'))}</td></tr>`;
 }).join('');
 return `<article class="report-paper schedule-paper schedule-quarter">${reportHeader(title,(lang==='en'?'Q'+q:'第'+q+'季度')+' · '+months.map(monthLabel).join(' · '))}
  <table class="schedule-grid"><colgroup>
   <col class="schedule-category"><col class="schedule-model"><col class="schedule-description">
   <col class="schedule-work"><col class="schedule-plan">${months.map(()=>'<col class="schedule-date"><col span="2">').join('')}<col class="schedule-notes">
  </colgroup><thead><tr>${head}<th rowspan="2" scope="col" data-bilingual="zh">${text('备注 / Notes')}</th></tr>
  <tr>${sub}</tr></thead><tbody>${body}</tbody></table></article>`;
}

function pmDeadlineLabel(task) {
 return lastServiceAction(task)?.kind==='reject'?'返工期限 / Rework deadline':'首次提交期限 / Initial deadline';
}
function pmReturnNote(note) {
 const text=esc(note);
 if(note.length<=100 && note.split('\n').length<=3)
  return `<div class="pm-return-note"><b>退回原因</b><p>${text}</p></div>`;
 return `<div class="pm-return-note"><b>退回原因</b>
  <p class="pm-note-preview" aria-hidden="true">${text}</p>
  <details><summary><span>展开完整原因</span><span>收起原因</span></summary><p>${text}</p></details></div>`;
}
function pmTaskSummary(t) {
 const latest=lastServiceAction(t);
 const late=pmOverdue(t,localDate());
 const status=late?(latest?.kind==='reject'?'返工逾期':'首次提交逾期'):reviewStatus(t,pmStatus);
 const deadline=t.status==='open'?`<div class="pm-current-deadline"><span>${reportChoice(pmDeadlineLabel(t))}</span><b>${esc(t.submission_deadline||'未记录')}</b></div>`:'';
 const returned=latest?.kind==='reject'?pmReturnNote(latest.note):'';
 return `<section class="pm-task-summary full"><div class="pm-summary-heading"><h3>${esc(t.equipment)}</h3><span class="badge ${late?'pm-late':equipmentStatusTone(t)}">${status}</span></div>
  <p>${esc(t.content)}</p>${deadline}${returned}</section>`;
}
function pmReworkDeadlineField() {
 const today=localDate();
 const suggested=new Date(today+'T12:00:00Z');
 suggested.setUTCDate(suggested.getUTCDate()+7);
 return field('返工期限','rework_due',suggested.toISOString().slice(0,10),'date',`min="${today}"`,
  '员工可在所选日期当天提交返工。');
}
function pmTaskDetail(t,rights) {
 const facts=pmTaskFacts(t)+serviceHistory(t), summary=pmTaskSummary(t), title='维护记录';
 const formContext=summary+`<details class="pm-context full"><summary>设备资料与验收记录</summary>${facts}</details>`;
 const workLabel=t.review_owner?'登记返工':'登记完成';
 const work=t.status==='open' && rights.work && (!t.work_owner || t.work_owner===state.user.id);
 const verify=mayReview(t,t.worker,rights.verify);
 showModal(title,summary+facts+'<div class="form-actions"><button id="print-repair">导出文档</button>'+
  transferButton(t)+rejectButton(verify)+(work || verify ? `<button id="pm-action" class="primary">${work?workLabel:'检查验收'}</button>`:'')+'</div>');
 modal.querySelector('#print-repair').onclick=()=>equipmentExport('维护记录 / Preventive maintenance record',[t],pmDocument);
 bindReject(t,'pm_reject',()=>formContext+repairText('退回原因','reason')+pmReworkDeadlineField());
 bindTransfer(t,'pm');
 modal.querySelector('#pm-action')?.addEventListener('click',()=>{
  modal.close();
  if(work){
   const redo=lastServiceAction(t)?.kind==='reject';
   const reason=pmOverdue(t,localDate())?pmArea(redo?'返工延迟原因':'首次提交延迟原因',redo?'rework_delay_reason':'delay_reason','',true):'';
   serviceForm(t,workLabel,formContext+pmArea(redo?'返工内容':'完成备注','note','',redo)+reason,'pm_complete','提交验收');
  } else serviceForm(t,title,formContext+'<label class="full">维护频率<select required name="frequency"><option value="">请选择</option><option value="ok">合理</option><option value="adjust">需要调整</option></select></label>'+
   pmArea('验收备注','note'),'pm_verify','验收并关闭');
 });
}

function pmOverdue(task,today) {
 return task.status==='open' && !!task.submission_deadline && task.submission_deadline<today;
}

async function maintenancePage() {
 const add=state.user.role==='manager'?'<button data-new-plan class="primary" aria-label="新建维护计划" disabled>＋ 新建<span>维护</span>计划</button>':'';
 equipmentPage('预防性维护',`<div class="pm-actions-head">
  <button id="pm-reminders" hidden aria-haspopup="dialog">
   <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 9a6 6 0 0 0-12 0c0 6-2.5 6-2.5 8h17C20.5 15 18 15 18 9M10 20a2.4 2.4 0 0 0 4 0"/></svg>
   <span>频率提醒</span><strong></strong>
  </button>${add}</div>`,'pm-panel','data-pm-print-year');
 const panel=document.querySelector('#pm-panel');
 try {
  const data=await api('maintenance');
  if (!panel.isConnected) return;
  const {equipment,plans,tasks,permissions,today}=data;
  const addButton=document.querySelector('[data-new-plan]');
  if(addButton){addButton.disabled=false;addButton.onclick=()=>chooseEquipment(addButton,rows=>{pmView='plans';draw();pmPlanForm(null,{},today,rows);});}
  const assetById=new Map(equipment.map(e=>[e.id,e]));
  const tabs={tasks:'待办',plans:'维护计划',history:'已关闭'};
  const btn=(attr,id,label)=>`<button data-${attr}="${id}">${label}</button>`;
  let month='', date='', predictions=[], forecastError='', forecastReady=false, request=0;
  const activePlans=plans.filter(p=>!assetById.get(p.equipment_id)?.retired);
  const currentTasks=()=>tasks.filter(t=>t.status!=='closed' && (!month || t.due.startsWith(date||month))).reverse();
  const futureTasks=()=>month?predictions.filter(t=>t.due.startsWith(date||month)):data.upcoming;
  const cycleLabel=p=>'每 '+p.interval+' '+(p.unit==='months'?'个月':reportChoice(pmUnits[p.unit]));
  const adjustments=activePlans.filter(p=>p.needs_adjustment);
  if(adjustments.length) {
   const reminders=document.querySelector('#pm-reminders');
   reminders.hidden=false;
   reminders.querySelector('strong').textContent=adjustments.length;
   reminders.setAttribute('aria-label',`维护频率提醒，${adjustments.length} 项待调整`);
   reminders.onclick=()=>{
    const items=adjustments.map(p=>{
     const review=tasks.filter(t=>t.plan_id===p.id && t.frequency==='adjust')
      .sort((a,b)=>String(b.verified).localeCompare(String(a.verified)))[0];
     return `<article class="pm-reminder">
      <h3>${esc(assetById.get(p.equipment_id).name)}</h3><p>${esc(p.content)}</p>
      <small>当前周期 · ${esc(cycleLabel(p))}　下次 · ${esc(p.next_due)}</small>
      ${review?`<div class="pm-review-note"><small>${esc(review.verified_by)} · ${esc(businessTime(review.verified))} 验收</small>
       <p>${esc(review.verify_note || '建议调整维护频率')}</p></div>`:''}
      ${permissions.manage?`<button class="primary" data-adjust="${p.id}">调整计划</button>`:''}
     </article>`;
    }).join('');
    showModal('维护频率提醒',`<div class="pm-reminders">${items}</div>`);
    modal.querySelectorAll('[data-adjust]').forEach(button=>button.onclick=()=>{
     const plan=adjustments.find(p=>p.id===Number(button.dataset.adjust));
     modal.close();
     pmPlanForm(assetById.get(plan.equipment_id),plan,today);
    });
   };
  }
  function taskScope() {
   const end = new Date(data.week_end+'T00:00:00Z');
   const start = new Date(end);
   start.setUTCDate(start.getUTCDate()-6);
   const format = (d,showYear) => (showYear ? d.getUTCFullYear()+'年' : '') +
       (d.getUTCMonth()+1)+'月'+d.getUTCDate()+'日';
   const week = format(start,true)+' – '+format(end,start.getUTCFullYear()!==end.getUTCFullYear());
   const controls = month ? `
    <label>计划月份<span class="pm-date-field">
     <input autocomplete="off" id="pm-month" type="month" value="${esc(month)}" required>
     <span aria-hidden="true">${esc(month.slice(0,4))}年${Number(month.slice(5))}月</span>
    </span></label>
    <label>具体日期<span class="pm-date-field">
     <input autocomplete="off" id="pm-date" type="date" aria-label="具体日期" value="${esc(date)}"
      min="${month}-01" max="${new Date(Date.UTC(+month.slice(0,4),+month.slice(5),0)).toISOString().slice(0,10)}">
     ${date?'':'<span aria-hidden="true">全部日期</span>'}
    </span></label>` : `
    <strong class="pm-week">${navIcon('maintenance')}${week}</strong>
    <small>含往期未结任务</small>`;
   return `<div class="pm-scope">
    <div class="pm-period" role="group" aria-label="查看范围">
     <button data-week aria-pressed="${!month}">本周</button>
     <button data-month aria-pressed="${!!month}">按月</button>
    </div>${controls}</div>`;
  }
  function draw() {
   let body,forecast='';
   if(pmView==='plans') {
    body=equipmentList(['设备 / 维护内容','周期 / 下次计划'],activePlans.map(p=>{
     const e=assetById.get(p.equipment_id);
     return equipmentRecord(e.name,p.content,[cycleLabel(p),'下次 '+p.next_due,e.model],
      p.needs_adjustment?'需调整':'执行中',permissions.manage?btn('pm-plan',p.id,'调整计划'):'',
      p.needs_adjustment?'needs-rework':'pm-current');
    }),'暂无维护计划');
   } else {
    const closed=pmView==='history';
    const rows=closed?tasks.filter(t=>t.status==='closed'):currentTasks();
    body=equipmentList(['设备 / 维护内容',closed?'计划 / 验收':'计划 / 期限'],rows.map(t=>{
     const late=pmOverdue(t,today), redo=lastServiceAction(t)?.kind==='reject';
     const label=late?(redo?'返工逾期':'首次提交逾期'):reviewStatus(t,pmStatus);
     const deadline=t.status==='open'?reportChoice(pmDeadlineLabel(t))+' '+(t.submission_deadline||'未记录'):'';
     return equipmentRecord(t.equipment,t.content,['计划 '+t.due,deadline,
      closed && t.verified?'验收 '+businessTime(t.verified):'',handoffAssignee(t),t.category],
      label,btn('pm-task',t.id,'查看'),late?'pm-late':equipmentStatusTone(t));
    }),closed?'暂无已关闭任务':'当前范围内暂无待办任务');
    if(!closed) {
     const future=futureTasks();
     if(future.length) forecast=`<section class="pm-forecast" aria-labelledby="forecast-title">
      <header>${navIcon('maintenance')}<h3 id="forecast-title">${month?'预计维护':'下周预计维护'}</h3><span>${future.length} 项</span></header>
      ${future.map(t=>`<article><time datetime="${esc(t.due)}">${esc(t.due)}</time>
       <div><strong>${esc(t.equipment)}</strong><small>${esc(t.category)}</small></div><p>${esc(t.content)}</p></article>`).join('')}
     </section>`;
    }
   }
   const filters=Object.entries(tabs).map(([k,v])=>`<button data-pm-view="${k}" aria-pressed="${k===pmView}">${v}</button>`).join('');
   const scope=pmView==='tasks'?taskScope():'';
   const scopedExport=pmView==='plans'?'<button data-print-plans>导出维护计划</button>':
    pmView==='tasks'?`<button data-print-tasks aria-label="导出当前清单" ${month && !forecastReady?'disabled':''}>导出<span>当前</span>清单</button>`:'';
   panel.innerHTML=equipmentToolbar('维护任务',filters,scopedExport)+scope+esc(forecastError)+body;
   panel.parentElement.querySelector('.pm-forecast')?.remove();
   if(forecast) panel.insertAdjacentHTML('afterend',forecast);
   enhanceLotPickers(panel);
  }
  async function selectMonth(selected) {
   const revision=++request;
   month=selected; date=''; predictions=[]; forecastError=''; forecastReady=false;
   draw();
   if(!selected) return;
   try {
    const rows=await api('maintenance-forecast?month='+selected);
    if(request!==revision) return;
    predictions=rows; forecastReady=true;
   } catch(error) {
    if(request!==revision) return;
    forecastError=error.message;
   }
   if(panel.isConnected) draw();
  }
  bindEquipmentExport(panel,()=>equipmentExport('年度预防性维护记录 / Annual preventive maintenance records',tasks,pmDocument,{yearOf:t=>t.annual_year}));
  panel.onchange=e=>{
   if(e.target.id==='pm-date'){date=e.target.value;draw();}
   if(e.target.id==='pm-month'){
    if(!e.target.value) { e.target.value=month; return; }
    selectMonth(e.target.value);
   }
  };
  panel.onclick=e=>{
   const b=e.target.closest('button'); if(!b) return;
   const d=b.dataset;
   if(d.week!==undefined && month) return selectMonth('');
   if(d.month!==undefined && !month) return selectMonth(today.slice(0,7));
   if(d.pmView){pmView=d.pmView;draw();return;}
   if(d.printPlans!==undefined){
    return equipmentTableExport('维护计划 / Maintenance plans',activePlans,[
     ['设备 / Equipment',p=>assetById.get(p.equipment_id)?.name],['维护内容 / Work',p=>p.content],
     ['计划周期 / Interval',(p,lang)=>pmIntervalLabel(p,lang)],
     ['下次计划日期 / Next scheduled date',p=>p.next_due],
     ['频率评估 / Frequency review',(p,lang)=>p.needs_adjustment?reportChoice('需调整 / Adjust',lang):'—']]);
   }
   if(d.printTasks!==undefined){
    return equipmentTableExport('维护任务清单 / Maintenance task list',[...currentTasks(),...futureTasks()],[
     ['计划日期 / Scheduled date',t=>t.due],['设备 / Equipment',t=>t.equipment],['维护内容 / Work',t=>t.content],
     ['状态 / Status',(t,lang)=>!t.status?reportChoice('预计 / Forecast',lang):pmOverdue(t,today)?
      reportChoice('逾期 / Overdue',lang):reviewStatus(t,pmStatus,lang)],
     ['提交期限 / Submission deadline',t=>t.submission_deadline]],date||month||today);
   }
   if(d.pmTask) return pmTaskDetail(tasks.find(t=>t.id===+d.pmTask),permissions);
   if(d.pmPlan){const p=plans.find(p=>p.id===+d.pmPlan);return pmPlanForm(assetById.get(p.equipment_id),p,today);}
  };
  draw();
 } catch(error) {if(panel.isConnected) panel.textContent=error.message;}
}
