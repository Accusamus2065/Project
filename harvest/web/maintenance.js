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
 equipmentPage('设备管理','<button class="primary" data-pm-new>＋ 新建设备</button>','equipment-registry');
 const panel=document.querySelector('#equipment-registry');
 const addButton=document.querySelector('[data-pm-new]');
 addButton.disabled=true;
 try {
  const equipment=await api('equipment');
  if(!panel.isConnected) return;
  const count=equipment.filter(e=>!e.retired).length;
  const filters=[['在用',count],['已停用',equipment.length-count]].map(([label,n],i)=>
   `<button data-retired="${i}" aria-pressed="${registryRetired===!!i}">${label} · ${n}</button>`).join('');
  panel.innerHTML=equipmentToolbar('设备档案',filters,'<input type="search" id="registry-search" autocomplete="off" aria-label="查找设备" placeholder="搜索名称、型号或类别"><button data-registry-print>导出设备清单</button>')+
   '<div class="registry-rows"></div>';
  const search=panel.querySelector('#registry-search');
  function draw(){
   const query=search.value.trim().toLocaleLowerCase();
   const rows=equipment.filter(e=>!!e.retired===registryRetired && [e.name,e.model,e.category].some(v=>v.toLocaleLowerCase().includes(query)));
   panel.querySelector('[data-registry-print]').onclick=()=>equipmentTableExport('设备档案 / Equipment register',rows,[
    ['设备编号 / Equipment ID',e=>e.id],['名称 / Name',e=>e.name],['类别 / Category',e=>e.category],
    ['型号 / Model',e=>e.model],['用途 / Description',e=>e.description],
    ['状态 / Status',(e,lang)=>reportChoice(e.retired?'已停用 / Inactive':'在用 / Active',lang)]]);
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
// Annual sheets use the scheduled quarter. Actual completion and verification retain their dates.
function pmDocument(rows,lang,title,year) {
 const text=label=>reportChoice(label,lang);
 const monthLabel=month=>lang==='en'
  ? ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][month-1] : month+'月';
 const quarterOf=t=>Math.floor((Number(t.due.slice(5,7))-1)/3);
 const quarters=[...new Set(rows.map(quarterOf))].sort();
 const columns=['类别 / Category','型号及名称 / Model and name','用途说明 / Description',
  '维护内容 / Preventive maintenance','计划安排 / Planned schedule'];
 const phases=['计划 / Plan','完成 / Done','检查 / Check'];
 const cell=value=>`<td>${esc(value)}</td>`;
 return quarters.map(q=>{
  const tasks=rows.filter(t=>quarterOf(t)===q).sort((a,b)=>a.category.localeCompare(b.category) ||
   a.equipment.localeCompare(b.equipment) || a.due.localeCompare(b.due));
  const months=year?[q*3+1,q*3+2,q*3+3]:[Number(tasks[0].due.slice(5,7))];
  const head=columns.map(c=>`<th rowspan="2" scope="col">${text(c)}</th>`).join('')+
   months.map(m=>`<th colspan="3" scope="colgroup">${monthLabel(m)}</th>`).join('');
  const sub=months.map(()=>phases.map(c=>`<th scope="col">${text(c)}</th>`).join('')).join('');
  const categorySizes=new Map();
  for(const task of tasks) categorySizes.set(task.category,(categorySizes.get(task.category)||0)+1);
  const body=tasks.map((t,index)=>{
   const month=Number(t.due.slice(5,7));
   const signed=(who,when)=>[who,when && businessTime(when)].filter(Boolean).join('\n');
   const events=[t.due,signed(t.worked_by,t.worked),signed(t.verified_by,t.verified)];
   const timeline=months.map(m=>events.map(value=>cell(m===month?value:'')).join('')).join('');
   const notes=[text('状态 / Status')+' · '+reviewStatus(t,pmStatus,lang),t.work_note,t.frequency &&
    text(t.frequency==='ok'?'频率合理 / Frequency suitable':'频率需调整 / Adjust frequency'),t.verify_note].filter(Boolean);
   const plan=t.interval+' '+text(pmUnits[t.unit]);
   const category=index && tasks[index-1].category===t.category ? '' :
    `<td rowspan="${categorySizes.get(t.category)}">${esc(t.category)}</td>`;
   return '<tr>'+category+[[t.model,t.equipment].filter(Boolean).join('\n'),t.description,t.content,plan]
    .map(cell).join('')+timeline+cell(notes.join('\n'))+'</tr>';
  }).join('');
  return `<article class="report-paper schedule-paper${year?' schedule-quarter':''}">${reportHeader(title,months.map(monthLabel).join(' · '))}
   <table class="schedule-grid"><colgroup>
    <col class="schedule-category"><col class="schedule-model"><col class="schedule-description">
    <col class="schedule-work"><col class="schedule-plan"><col span="${months.length*3}"><col class="schedule-notes">
   </colgroup><thead><tr>${head}<th rowspan="2" scope="col">${text('备注 / Notes')}</th></tr>
   <tr>${sub}</tr></thead><tbody>${body}</tbody></table>${tasks.filter(t=>t.history?.length).map(t=>`<section class="schedule-history"><h3>${esc(t.equipment)} · ${esc(t.due)} · #${t.id}</h3>${serviceHistory(t,lang)}</section>`).join('')}</article>`;
 }).join('');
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
 const add=state.user.role==='manager'?'<button data-new-plan class="primary" disabled>＋ 新建维护计划</button>':'';
 equipmentPage('预防性维护',add,'pm-panel');
 const panel=document.querySelector('#pm-panel');
 try {
  const data=await api('maintenance');
  if (!panel.isConnected) return;
  const {equipment,plans,tasks,permissions,today}=data;
  const addButton=document.querySelector('[data-new-plan]');
  if(addButton){addButton.disabled=false;addButton.onclick=()=>chooseEquipment(addButton,rows=>{pmView='plans';draw();pmPlanForm(null,{},today,rows);});}
  const assetById=new Map(equipment.map(e=>[e.id,e]));
  const adjustmentCount=plans.filter(p=>p.needs_adjustment && !assetById.get(p.equipment_id)?.retired).length;
  const tabs={tasks:'待办',plans:'维护计划'+(adjustmentCount?' · '+adjustmentCount+' 项频率待调整':''),history:'历史'};
  const btn=(attr,id,label)=>`<button data-${attr}="${id}">${label}</button>`;
  let historyYear=today.slice(0,4);
  const years=[...new Set([historyYear,...tasks.map(t=>t.due.slice(0,4))])].sort().reverse();
  let month='', date='', predictions=[], forecastError='', forecastReady=false, request=0;
  const activePlans=plans.filter(p=>!assetById.get(p.equipment_id)?.retired);
  const currentTasks=()=>tasks.filter(t=>month?t.due.startsWith(date||month):t.status!=='closed').reverse();
  const futureTasks=()=>month?predictions.filter(t=>t.due.startsWith(date||month)):data.upcoming;
  function draw() {
   let body='';
   if(pmView==='plans') {
    body=activePlans.map(p=>{
     const e=assetById.get(p.equipment_id);
     const cycle='每 '+p.interval+' '+(p.unit==='months'?'个月':reportChoice(pmUnits[p.unit]));
     return equipmentRecord(e.name,p.content,[e.model,cycle,'下次 '+p.next_due],p.needs_adjustment?'频率需调整':'执行中',permissions.manage?btn('pm-plan',p.id,'调整计划'):'',p.needs_adjustment?'needs-rework':'pm-current');
    }).join('');
   } else {
    const rows=pmView==='history'?tasks.filter(t=>t.status==='closed' && t.due.startsWith(historyYear)):currentTasks();
    body=rows.map(t=>{
     const late=pmOverdue(t,today), redo=lastServiceAction(t)?.kind==='reject';
     const label=late?(redo?'返工逾期':'首次提交逾期'):reviewStatus(t,pmStatus);
     const deadline=t.status==='open'?reportChoice(pmDeadlineLabel(t))+' '+(t.submission_deadline||'未记录'):'';
     return equipmentRecord(t.equipment,t.content,['计划 '+t.due,deadline,handoffAssignee(t),t.category],label,btn('pm-task',t.id,'查看'),late?'pm-late':equipmentStatusTone(t));
    }).join('');
    if(pmView==='tasks'){
     const future=futureTasks();
     if(future?.length) body+='<h3 class="pm-forecast-title">'+(month?'预计维护':'下周预计维护')+'</h3>'+
      future.map(t=>equipmentRecord(t.equipment,t.content,[t.due,t.category],'计划中','')).join('');
    }
   }
   const filters=Object.entries(tabs).map(([k,v])=>`<button data-pm-view="${k}" aria-pressed="${k===pmView}">${v}</button>`).join('');
   const reportControls=yearTools('pm-year',years,historyYear,btn('pm-print-year',0,'导出年度记录'));
   let scope='';
   if(pmView==='tasks') scope=`<div class="pm-scope"><label>计划月份<input autocomplete="off" id="pm-month" type="month" value="${esc(month)}"></label>${month?`<label>具体日期<input autocomplete="off" id="pm-date" type="date" value="${esc(date)}" min="${month}-01" max="${new Date(Date.UTC(+month.slice(0,4),+month.slice(5),0)).toISOString().slice(0,10)}"></label><button data-week>返回本周</button>`:`<small>本周截至 ${data.week_end} · 含往期未结任务</small>`}</div>`;
   const scopedExport=pmView==='plans'?'<button data-print-plans>导出维护计划</button>':
    pmView==='tasks'?`<button data-print-tasks ${month && !forecastReady?'disabled':''}>导出当前清单</button>`:'';
   panel.innerHTML=equipmentToolbar('维护任务',filters,scopedExport+reportControls)+scope+esc(forecastError)+(body||'<p class="empty">暂无记录</p>');
   enhanceLotPickers(panel);
  }
  panel.onchange=async e=>{
   if(e.target.id==='pm-year'){historyYear=e.target.value;draw();}
   if(e.target.id==='pm-date'){date=e.target.value;draw();}
   if(e.target.id==='pm-month'){
    const revision=++request;
    month=e.target.value;date='';predictions=[];forecastError='';forecastReady=false;draw();
    if(!month)return;
    const selected=month;
    try {const rows=await api('maintenance-forecast?month='+selected);if(request===revision){predictions=rows;forecastReady=true;}}
    catch(error){if(request===revision) forecastError=error.message;}
    if(panel.isConnected && selected===month) draw();
   }
  };
  panel.onclick=e=>{
   const b=e.target.closest('button'); if(!b) return;
   const d=b.dataset;
   if(d.week!==undefined){request++;month='';date='';forecastError='';draw();return;}
   if(d.pmView){pmView=d.pmView;draw();return;}
   if(d.printPlans!==undefined){
    return equipmentTableExport('维护计划 / Maintenance plans',activePlans,[
     ['设备 / Equipment',p=>assetById.get(p.equipment_id)?.name],['维护内容 / Work',p=>p.content],
     ['计划周期 / Interval',(p,lang)=>p.interval+' '+reportChoice(pmUnits[p.unit],lang)],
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
   if(d.pmPrintYear!==undefined){
    const selected=tasks.filter(t=>t.due.startsWith(historyYear));
    equipmentExport('年度预防性维护记录 / Annual preventive maintenance records',selected,pmDocument,historyYear);
    return;
   }
   if(d.pmTask) return pmTaskDetail(tasks.find(t=>t.id===+d.pmTask),permissions);
   if(d.pmPlan){const p=plans.find(p=>p.id===+d.pmPlan);return pmPlanForm(assetById.get(p.equipment_id),p,today);}
  };
  draw();
 } catch(error) {if(panel.isConnected) panel.textContent=error.message;}
}
