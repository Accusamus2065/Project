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
  const {equipment}=await api('maintenance');
  return [...new Set(equipment.map(row=>row.category))].sort((a,b)=>a.localeCompare(b,'zh'));
 },(category,query)=>category.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
 if(!e.id) input.focus();
}
function pmPlanForm(e,p={},today) {
 repairForm('维护计划',
  `<p class="full">${esc(e.name)} · ${esc(e.model)}</p>`+
  `<input type="hidden" name="equipment_id" value="${e.id}">`+
  pmArea('维护内容','content',p.content,true)+
  field('下次计划日期','next_due',p.next_due || today,'date')+
  `<fieldset class="pm-cycle"><legend>维护周期</legend><div class="pm-cycle-controls">
    <label for="pm-interval">每隔</label><input id="pm-interval" name="interval" type="number" min="1" max="365" step="1" required value="${esc(p.interval || 1)}">
    <select name="unit" aria-label="周期单位">${Object.entries(pmUnits).map(([k,v])=>`<option value="${k}" ${(p.unit||'weeks')===k?'selected':''}>${reportChoice(v)}</option>`).join('')}</select></div></fieldset>`,
  'pm_plan','保存计划',p.id);
}
function pmTaskFacts(t,lang="zh") {
 const pairs=[['设备 / Equipment',t.equipment],['类别 / Category',t.category],['型号 / Model',t.model],
  ['用途 / Description',t.description],['维护内容 / Maintenance',t.content],['原计划日期 / Scheduled date',t.due],
  ['原定周期 / Planned interval',t.interval+' '+reportChoice(pmUnits[t.unit],lang)],['状态 / Status',reportChoice(pmStatus[t.status],lang)],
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
   const notes=[text('状态 / Status')+' · '+text(pmStatus[t.status]),t.work_note,t.frequency &&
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
   <tr>${sub}</tr></thead><tbody>${body}</tbody></table></article>`;
 }).join('');
}

function pmTaskDetail(t,rights) {
 const facts=pmTaskFacts(t), title='维护记录';
 const work=t.status==='open' && rights.work;
 const verify=t.status==='review' && rights.verify && t.worker!==state.user.id;
 showModal(title,facts+'<div class="form-actions"><button id="print-repair">导出文档</button>'+
  (work || verify ? `<button id="pm-action" class="primary">${work?'登记完成':'检查验收'}</button>`:'')+'</div>');
 modal.querySelector('#print-repair').onclick=()=>equipmentExport('维护记录 / Preventive maintenance record',[t],pmDocument);
 modal.querySelector('#pm-action')?.addEventListener('click',()=>{
  modal.close();
  if(work) repairForm(title,facts+pmArea('完成备注','note'),'pm_complete','提交验收',t.id);
  else repairForm(title,facts+'<label class="full">维护频率<select required name="frequency"><option value="">请选择</option><option value="ok">合理</option><option value="adjust">需要调整</option></select></label>'+
   pmArea('验收备注','note'),'pm_verify','验收并关闭',t.id);
 });
}

async function maintenancePage() {
 const add=state.user.role==='manager'?'<button data-pm-new class="primary" disabled>＋ 新建设备</button>':'';
 equipmentPage('预防性维护',add,'pm-panel');
 const panel=document.querySelector('#pm-panel');
 try {
  const data=await api('maintenance');
  if (!panel.isConnected) return;
  const {equipment,plans,tasks,permissions,today}=data;
  const addButton=document.querySelector('[data-pm-new]');
  if(addButton){addButton.disabled=false;addButton.onclick=()=>{pmView='plans';draw();pmEquipmentForm();};}
  const adjustmentCount=plans.filter(p=>p.needs_adjustment && equipment.some(e=>e.id===p.equipment_id && !e.retired)).length;
  const tabs={tasks:'待办',plans:'设备与计划'+(adjustmentCount?' · '+adjustmentCount+' 项频率待调整':''),history:'历史'};
  const btn=(attr,id,label)=>`<button data-${attr}="${id}">${label}</button>`;
  let historyYear=today.slice(0,4);
  const years=[...new Set([historyYear,...tasks.map(t=>t.due.slice(0,4))])].sort().reverse();
  function draw() {
   let body='';
   if(pmView==='plans') {
    body=equipment.map(e=>{
     const manage=permissions.manage && !e.retired;
     const actions=manage?`<div class="asset-settings">${btn('pm-edit',e.id,'编辑')}${btn('pm-retire',e.id,'停用')}</div>`:'';
     const items=plans.filter(p=>p.equipment_id===e.id);
     const plansHtml=items.map(p=>`<li><div><strong>${esc(p.content)}</strong><small>每 ${p.interval} ${p.unit==='months'?'个月':reportChoice(pmUnits[p.unit])} · ${e.retired?'已停用':'下次维护 '+esc(p.next_due)}${p.needs_adjustment?' · 频率需调整':''}</small></div>${manage?btn('pm-plan',p.id,'调整计划'):''}</li>`).join('');
     return `<article class="pm-asset"><header><div><h3>${esc(e.name)}${e.retired?' · 已停用':''}</h3><small>${[e.category,e.model].filter(Boolean).map(esc).join(' · ')}</small></div>${actions}</header>
      ${e.description?`<p>${esc(e.description)}</p>`:''}
      <section class="asset-plans"><header><h4>维护计划 · ${items.length}</h4>${manage?btn('pm-add-plan',e.id,'＋ 添加计划'):''}</header>
      ${plansHtml?`<ul>${plansHtml}</ul>`:'<p>暂无维护计划</p>'}</section></article>`;
    }).join('');
   } else {
    const rows=tasks.filter(t=>pmView==='history' ? t.status==='closed' && t.due.startsWith(historyYear) : t.status!=='closed');
    if(pmView==='tasks') rows.reverse();
    body=rows.map(t=>equipmentRecord(t.equipment,t.content,[t.due,t.category],t.status==='open' && t.due<today?'逾期':reportChoice(pmStatus[t.status]),btn('pm-task',t.id,'查看'))).join('');
   }
   const filters=Object.entries(tabs).map(([k,v])=>`<button data-pm-view="${k}" aria-pressed="${k===pmView}">${v}</button>`).join('');
   const reportControls=yearTools('pm-year',years,historyYear,btn('pm-print-year',0,'导出年度记录'));
   panel.innerHTML=equipmentToolbar('维护任务',filters,reportControls)+(body||'<p class="empty">暂无记录</p>');
   enhanceLotPickers(panel);
  }
  panel.onchange=e=>{if(e.target.id==='pm-year'){historyYear=e.target.value;draw();}};
  panel.onclick=e=>{
   const b=e.target.closest('button'); if(!b) return;
   const d=b.dataset;
   if(d.pmView){pmView=d.pmView;draw();return;}
   if(d.pmPrintYear!==undefined){
    const selected=tasks.filter(t=>t.due.startsWith(historyYear));
    equipmentExport('年度预防性维护记录 / Annual preventive maintenance records',selected,pmDocument,historyYear);
    return;
   }
   if(d.pmNew!==undefined) return pmEquipmentForm();
   if(d.pmTask) return pmTaskDetail(tasks.find(t=>t.id===+d.pmTask),permissions);
   if(d.pmPlan){const p=plans.find(p=>p.id===+d.pmPlan);return pmPlanForm(equipment.find(e=>e.id===p.equipment_id),p,today);}
   const asset=equipment.find(e=>e.id===Number(d.pmAddPlan || d.pmEdit || d.pmRetire));
   if(d.pmAddPlan) return pmPlanForm(asset,{},today);
   if(d.pmEdit) return pmEquipmentForm(asset);
   if(d.pmRetire) repairForm('停用设备',`<p class="full">${esc(asset.name)} · 停止生成后续任务，既有记录保留。</p>`,'pm_retire','确认停用',asset.id);
  };
  draw();
 } catch(error) {if(panel.isConnected) panel.textContent=error.message;}
}
