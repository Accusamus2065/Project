'use strict';
const pmUnits = {days:'天 / days',weeks:'周 / weeks',months:'月 / months'};
const pmStatus = {open:'待维护 / Due',review:'待验收 / Awaiting verification',closed:'已关闭 / Closed'};
let pmView = 'tasks';

function pmArea(label,name,value='',required=false) {
 return `<label class="full purchase-specs">${label}<textarea rows="3" name="${name}" maxlength="1500" ${required?'required':''}>${esc(value)}</textarea></label>`;
}
function pmEquipmentForm(e={},equipment=[]) {
 const categories = [...new Set(equipment.map(row=>row.category))];
 repairForm('设备档案 / Equipment',
  field('设备类别 / Category','category',e.category,'text','list="pm-categories" maxlength="120"')+
  '<datalist id="pm-categories">'+categories.map(c=>`<option value="${esc(c)}"></option>`).join('')+'</datalist>'+
  field('设备名称 / Name','name',e.name,'text','maxlength="120"')+
  `<label>型号 / Model<input name="model" maxlength="120" value="${esc(e.model)}"></label>`+
  pmArea('用途说明 / Description','description',e.description),'pm_equipment','保存 / Save',e.id);
}
function pmPlanForm(e,p={},today) {
 repairForm('维护计划 / Maintenance plan',
  `<p class="full">${esc(e.name)} · ${esc(e.model)}</p>`+
  `<input type="hidden" name="equipment_id" value="${e.id}">`+
  pmArea('维护内容 / Preventive maintenance','content',p.content,true)+
  field('下次计划日期 / Next due','next_due',p.next_due || today,'date')+
  field('每隔 / Repeat every','interval',p.interval || 1,'number','min="1" max="365" step="1"')+
  `<label>周期单位 / Unit<select name="unit">${Object.entries(pmUnits).map(([k,v])=>`<option value="${k}" ${(p.unit||'weeks')===k?'selected':''}>${v}</option>`).join('')}</select></label>`,
  'pm_plan','保存计划 / Save plan',p.id);
}
function pmTaskFacts(t) {
 const pairs=[['设备 / Equipment',t.equipment],['类别 / Category',t.category],['型号 / Model',t.model],
  ['用途 / Description',t.description],['维护内容 / Maintenance',t.content],['原计划日期 / Scheduled date',t.due],
  ['原定周期 / Planned interval',t.interval+' '+pmUnits[t.unit]],['状态 / Status',pmStatus[t.status]],
  ['执行人 / Completed by',t.worked_by],['完成时间 / Completed on',t.worked && businessTime(t.worked)],
  ['完成备注 / Work notes',t.work_note],['检查人 / Verified by',t.verified_by],
  ['验收时间 / Verified on',t.verified && businessTime(t.verified)],
  ['频率评估 / Frequency review',t.frequency && (t.frequency==='ok'?'合理 / Suitable':'需调整 / Adjust')],
  ['验收备注 / Verification notes',t.verify_note]];
 return '<dl class="repair-facts full">'+pairs.filter(([,v])=>v).map(([label,value])=>`<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`).join('')+'</dl>';
}
function pmTaskDetail(t,rights) {
 const facts=pmTaskFacts(t), title='维护记录 / Maintenance record';
 const work=t.status==='open' && rights.work;
 const verify=t.status==='review' && rights.verify && t.worker!==state.user.id;
 showModal(title,facts+'<div class="form-actions"><button id="print-repair">打印 / PDF</button>'+
  (work || verify ? `<button id="pm-action" class="primary">${work?'登记完成 / Complete':'检查验收 / Verify'}</button>`:'')+'</div>');
 modal.querySelector('#print-repair').onclick=()=>window.print();
 modal.querySelector('#pm-action')?.addEventListener('click',()=>{
  modal.close();
  if(work) repairForm(title,facts+pmArea('完成备注 / Work notes','note'),'pm_complete','提交验收 / Submit for verification',t.id);
  else repairForm(title,facts+'<label class="full">维护频率 / Maintenance frequency<select required name="frequency"><option value="">请选择 / Select</option><option value="ok">合理 / Suitable</option><option value="adjust">需要调整 / Needs adjustment</option></select></label>'+
   pmArea('验收备注 / Verification notes','note'),'pm_verify','验收并关闭 / Verify and close',t.id);
 });
}

async function maintenancePage() {
 content(heading('预防性维护 / Preventive maintenance','设备维护和维修 / Equipment maintenance and repair')+
  equipmentTabs()+'<section id="pm-panel" class="card" aria-live="polite">正在读取维护计划…</section>');
 bindEquipmentTabs();
 const panel=document.querySelector('#pm-panel');
 try {
  const data=await api('maintenance');
  if (!panel.isConnected) return;
  const {equipment,plans,tasks,permissions,today}=data;
  const adjustmentCount=plans.filter(p=>p.needs_adjustment && equipment.some(e=>e.id===p.equipment_id && !e.retired)).length;
  const tabs={tasks:'待办 / Tasks',plans:'设备与计划 / Schedules'+(adjustmentCount?' · '+adjustmentCount+' 项频率待调整':''),history:'历史 / History'};
  const btn=(attr,id,label)=>`<button data-${attr}="${id}">${label}</button>`;
  let historyYear=today.slice(0,4);
  const years=[...new Set([historyYear,...tasks.map(t=>t.due.slice(0,4))])].sort().reverse();
  function draw() {
   let body='';
   if(pmView==='plans') {
    body=equipment.map(e=>{
     const actions=permissions.manage && !e.retired ? btn('pm-add-plan',e.id,'＋ 计划 / Plan')+btn('pm-edit',e.id,'编辑 / Edit')+btn('pm-retire',e.id,'停用 / Retire') : '';
     const plansHtml=plans.filter(p=>p.equipment_id===e.id).map(p=>`<li><div>${esc(p.content)}<small>${p.interval} ${pmUnits[p.unit]} · ${e.retired?'已停用 / Retired':'下次 / Next '+esc(p.next_due)}${p.needs_adjustment?' · 频率需调整 / Review frequency':''}</small></div>${permissions.manage && !e.retired?btn('pm-plan',p.id,'调整 / Edit plan'):''}</li>`).join('');
     return `<article class="pm-asset"><small>${esc(e.category)} · ${esc(e.model)}</small><h3>${esc(e.name)} ${e.retired?' · 已停用 / Retired':''}</h3><p>${esc(e.description)}</p><div class="pm-actions">${actions}</div><ul>${plansHtml}</ul></article>`;
    }).join('');
   } else {
    const rows=tasks.filter(t=>pmView==='history' ? t.status==='closed' && t.due.startsWith(historyYear) : t.status!=='closed');
    if(pmView==='tasks') rows.reverse();
    body=rows.map(t=>`<article class="purchase-row repair-row"><div><small>${esc(t.due)} · ${esc(t.category)}</small><h3>${esc(t.equipment)}</h3><span>${esc(t.content)}</span></div><div><span class="badge pending">${t.status==='open' && t.due<today?'逾期 / Overdue':pmStatus[t.status]}</span> ${btn('pm-task',t.id,'查看 / View')}</div></article>`).join('');
   }
   const reportControls=pmView==='history' ? '<label>年度 / Year<select id="pm-year">'+years.map(y=>`<option ${y===historyYear?'selected':''}>${y}</option>`).join('')+'</select></label>'+btn('pm-print-year',0,'年度记录 / Print year') : '';
   panel.innerHTML='<div class="card-head pm-actions"><div class="purchase-tabs pm-tabs">'+Object.entries(tabs).map(([k,v])=>`<button data-pm-view="${k}" aria-pressed="${k===pmView}">${v}</button>`).join('')+'</div>'+
    reportControls+(pmView==='plans' && permissions.manage?btn('pm-new',0,'＋ 设备 / Equipment'):'')+'</div>'+(body||'<p class="empty">暂无记录 / No records</p>');
  }
  panel.onchange=e=>{if(e.target.id==='pm-year'){historyYear=e.target.value;draw();}};
  panel.onclick=e=>{
   const b=e.target.closest('button'); if(!b) return;
   const d=b.dataset;
   if(d.pmView){pmView=d.pmView;draw();return;}
   if(d.pmPrintYear!==undefined){
    const selected=tasks.filter(t=>t.due.startsWith(historyYear));
    showModal(historyYear+' 年度维护记录 / Annual preventive maintenance records',
     (selected.map(t=>'<article class="pm-print-task">'+pmTaskFacts(t)+'</article>').join('')||'<p>该年度暂无记录 / No records this year</p>')+
     '<div class="form-actions"><button id="print-repair">打印 / PDF</button></div>');
    modal.querySelector('#print-repair').onclick=()=>window.print();
    return;
   }
   if(d.pmNew!==undefined) return pmEquipmentForm({},equipment);
   if(d.pmTask) return pmTaskDetail(tasks.find(t=>t.id===+d.pmTask),permissions);
   if(d.pmPlan){const p=plans.find(p=>p.id===+d.pmPlan);return pmPlanForm(equipment.find(e=>e.id===p.equipment_id),p,today);}
   const asset=equipment.find(e=>e.id===Number(d.pmAddPlan || d.pmEdit || d.pmRetire));
   if(d.pmAddPlan) return pmPlanForm(asset,{},today);
   if(d.pmEdit) return pmEquipmentForm(asset,equipment);
   if(d.pmRetire) repairForm('停用设备 / Retire equipment',`<p class="full">${esc(asset.name)} · 停止生成后续任务，既有记录保留。 / Future scheduling will stop. Existing tasks will be retained.</p>`,'pm_retire','确认停用 / Retire',asset.id);
  };
  draw();
 } catch(error) {if(panel.isConnected) panel.textContent=error.message;}
}
