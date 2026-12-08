'use strict';

const repairStages = {open:'待维修 / Open',review:'待验收 / Awaiting verification',closed:'已关闭 / Closed'};
const repairAccessFields = [
 ['repair_create_access','报修'], ['repair_work_access','维修与保养执行'], ['repair_verify_access','维修与保养验收']
];

function repairAccessInputs(user = {role:'employee'}) {
 if (user.role !== 'employee') return '';
 return repairAccessFields.map(([key,label]) => `<label>维修权限 · ${label}<select name="${key}"><option value="0">关闭</option><option value="1" ${user[key] ? 'selected' : ''}>允许</option></select></label>`).join('');
}

function repairText(label,name) {
 return `<label class="full purchase-specs">${label}<textarea name="${name}" required maxlength="1500" rows="3"></textarea></label>`;
}

function repairForm(title,fields,action,button,id) {
 formModal(title,fields,action,id ? {id} : {});
 modal.querySelector('[type=submit]').textContent=button;
}

function lastServiceAction(record) {
 return record.history?.findLast(event=>event.kind!=='transfer');
}
function reviewStatus(record,stages,lang='zh') {
 const redo=lastServiceAction(record)?.kind==='reject';
 return reportChoice(redo?'待返工 / Rework required':stages[record.status],lang);
}
function mayReview(record,worker,allowed) {
 return allowed && record.status==='review' && worker!==state.user.id &&
  !record.history?.some(event=>event.kind==='submit' && event.actor===state.user.id) &&
  (!record.review_owner || record.review_owner===state.user.id);
}
function serviceHistory(record,lang='zh') {
 if(!record.history?.length) return '';
 const text=label=>reportChoice(label,lang);
 const labels={submit:'提交验收 / Submitted',reject:'退回返工 / Returned for rework',pass:'验收通过 / Accepted'};
 let returned=false;
 return '<section class="service-history full"><h3>'+text('执行与验收记录 / Work and inspection history')+'</h3>'+
  record.history.map(h=>{
   if(h.kind==='transfer'){
    const title=text(h.transfer_role==='work'?'转交返工 / Rework reassigned':'转交复验 / Reinspection reassigned');
    return `<div class="service-event-transfer"><strong>${title}</strong>
     <p>${text('原负责人 / Previous assignee')} · ${esc(h.from_name)}</p><p>${text('接手人 / New assignee')} · ${esc(h.to_name)}</p>
     <p>${text('转交原因 / Reason for reassignment')} · ${esc(h.note)}</p>
     <p class="handoff-byline">${text('经办经理 / Manager')} · ${esc(h.actor_name)} · ${esc(businessTime(h.at))}</p></div>`;
   }
   let title=text(labels[h.kind]), timing='', outcome='', reason=text('延迟原因 / Delay reason');
   if(h.flow==='pm' && h.kind==='reject'){
    returned=true;
    timing=text('返工期限 / Rework deadline')+' · '+(h.deadline || text('未记录 / Not recorded'));
   }
   if(h.flow==='pm' && h.kind==='submit'){
    const redo=returned;
    title=text(redo?'返工提交 / Rework submission':'首次提交 / Initial submission');
    const status={on_time:'按时 / On time',late:'逾期 / Late'};
    outcome=`<span class="pm-outcome ${esc(h.timeliness || 'unknown')}">${text(status[h.timeliness] || '时效未记录 / Timeliness not recorded')}</span>`;
    if(h.deadline) timing=text(redo?'返工期限 / Rework deadline':'首次提交期限 / Initial deadline')+' '+h.deadline;
    if(h.timeliness==='late') reason=text(redo?'返工延迟原因 / Rework delay reason':'首次提交延迟原因 / Initial delay reason');
   }
   const byline=esc(h.actor_name)+' · '+esc(businessTime(h.at));
   const heading=h.flow==='pm'?`<div class="pm-event-head"><strong>${title}</strong>${outcome}</div><small class="pm-byline">${byline}</small>`:`<strong>${title}</strong> · ${byline}`;
   return `<div class="service-event-${esc(h.kind)}">${heading}
    ${timing?`<p class="pm-event-deadline">${esc(timing)}</p>`:''}${h.note?`<p>${esc(h.note)}</p>`:''}${h.delay_reason?`<p>${reason} · ${esc(h.delay_reason)}</p>`:''}
    ${h.photo_id?`<a href="/api/service-photo?id=${h.photo_id}" target="_blank" rel="noopener"><img src="/api/service-photo?id=${h.photo_id}" alt="${text('照片凭证 / Photo evidence')}"></a>`:''}</div>`;
  }).join('')+'</section>';
}
async function prepareServicePhoto(values) {
 const file=values.photo;
 delete values.photo;
 if(!file?.size) return values;
 if(!['image/jpeg','image/png'].includes(file.type)) throw Error('请选择 JPG 或 PNG 照片');
 const bitmap=await createImageBitmap(file);
 try {
  const scale=Math.min(1,1600/Math.max(bitmap.width,bitmap.height));
  const canvas=document.createElement('canvas');
  canvas.width=Math.max(1,Math.round(bitmap.width*scale));
  canvas.height=Math.max(1,Math.round(bitmap.height*scale));
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
  values.photo=canvas.toDataURL('image/jpeg',0.82).split(',')[1];
  return values;
 } finally {bitmap.close();}
}
function serviceForm(record,title,fields,action,button) {
 const upload='<label class="full">照片凭证（选填）<input type="file" name="photo" accept="image/jpeg,image/png"></label>';
 formModal(title,fields+upload,action,{id:record.id,revision:record.history?.at(-1)?.id || 0},prepareServicePhoto);
 modal.querySelector('[type=submit]').textContent=button;
}
function rejectButton(allowed) {
 return allowed?'<button id="service-reject" class="danger">退回返工</button>':'';
}
function bindReject(record,action,fields=()=>repairText('退回原因','reason')) {
 modal.querySelector('#service-reject')?.addEventListener('click',()=>{
  modal.close();
  serviceForm(record,'退回原执行人',fields(),action,'确认退回');
 });
}
function transferButton(record) {
 if(state.user.role!=='manager' || !record.review_owner || !['open','booked','review'].includes(record.status)) return '';
 return '<button id="service-transfer">转交</button>';
}
function handoffAssignee(record) {
 if(record.status==='closed') return '';
 const review=record.status==='review';
 const role=review?'review':'work';
 const owner=review?record.review_owner:record.work_owner;
 const transfer=record.history?.findLast(event=>event.kind==='transfer' && event.transfer_role===role);
 return transfer && transfer.to_id===owner ? (review?'复验负责人':'返工负责人')+' · '+transfer.to_name : '';
}
function bindTransfer(record,flow) {
 const button=modal.querySelector('#service-transfer');
 if(!button) return;
 button.onclick=async ()=>{
  button.disabled=true;
  try {
   const options=await api('service-transfer-options?'+new URLSearchParams({flow,id:record.id}));
   if(!button.isConnected || !modal.open) return;
   if(options.revision!==record.history.at(-1).id){
    modal.close(); await refresh(); notify('工单已更新，请重新打开后转交'); return;
   }
   const title=options.role==='work'?'转交返工':'转交复验';
   const context=`<div class="handoff-context full"><strong>${esc(record.equipment)} · #${record.id}</strong><p>当前${options.role==='work'?'执行人':'检查人'} · ${esc(options.from_name)}</p></div>`;
   modal.close();
   if(!options.candidates.length){
    showModal(title,context+'<p>暂无具备相应权限且符合本单分工的接手人。</p>'); return;
   }
   const counts=new Map();
   for(const person of options.candidates) counts.set(person.name,(counts.get(person.name)||0)+1);
   const choices=options.candidates.map(p=>`<option value="${esc(p.id)}">${esc(p.name)}${counts.get(p.name)>1?' · #'+esc(p.id):''}</option>`).join('');
   formModal(title,context+`<label class="full">接手人<select required name="to_id"><option value="">请选择接手人</option>${choices}</select></label>`+
    repairText('转交原因','reason'),'service_transfer',{id:record.id,flow,revision:options.revision});
   modal.querySelector('[type=submit]').textContent='确认转交';
  } catch(error){if(button.isConnected && modal.open) notify(error.message);}
  finally {button.disabled=false;}
 };
}
function inspectionPercent(count, total) {
 return total ? (100 * count / total).toFixed(1) + '%' : '—';
}

function inspectionTable(rows, byPerson) {
 const flowNames={repair:'维修工单',pm:'预防性维护',external:'第三方维护'};
 const counts=['completed','first_passed','reworked','total','rejected'];
 function cells(r){
  const passed=r.total-r.rejected;
  return [r.completed,r.first_passed,inspectionPercent(r.first_passed,r.completed),r.reworked,
   r.total,passed,r.rejected,inspectionPercent(passed,r.total),inspectionPercent(r.rejected,r.total)]
   .map(value=>`<td>${value}</td>`).join('');
 }
 function group(items,label){
  if(!items.length)return '';
  const people=new Map();
  for(const row of items){
   if(!people.has(row.id))people.set(row.id,[]);
   people.get(row.id).push(row);
  }
  let html=`<tbody><tr class="inspection-group"><th colspan="11" scope="rowgroup">${label}</th></tr>`;
  for(const records of people.values()){
   if(byPerson && records.length>1){
    const totals=Object.fromEntries(counts.map(k=>[k,records.reduce((sum,r)=>sum+r[k],0)]));
    html+=`<tr><th scope="row">${esc(records[0].name)}</th><td>维修工单＋预防性维护</td>${cells(totals)}</tr>`;
   } else {
    html+=records.map(r=>`<tr><th scope="row">${esc(r.name)}</th><td>${flowNames[r.flow]}</td>${cells(r)}</tr>`).join('');
   }
  }
  return html+'</tbody>';
 }
 return `<div class="table-wrap inspection-table" tabindex="0" role="region" aria-label="人员验收统计表"><table aria-label="人员验收统计">
  <thead><tr><th rowspan="2" scope="col">人员</th><th rowspan="2" scope="col">业务</th>
   <th colspan="4">按工单统计</th><th colspan="5">按验收次数统计</th></tr>
   <tr>${['完成单数','首次通过单数','首次通过率','返工单数','验收次数','通过次数','退回次数','通过率','不通过率'].map(h=>`<th scope="col">${h}</th>`).join('')}</tr></thead>
  ${group(rows.filter(r=>r.flow!=='external'),'内部维修与维护 · 执行人')}
  ${group(rows.filter(r=>r.flow==='external'),'第三方维护 · 到场登记人')}</table></div>`;
}

async function showRates() {
 equipmentPage('人员验收统计','','inspection-rates');
 const panel=document.querySelector('#inspection-rates');
 let year=Number(state.business_date.slice(0,4)), decade;
 panel.innerHTML=`<header class="rates-heading"><h2>人员验收统计</h2><div class="equipment-filters" aria-label="统计方式"><button data-view="flow" aria-pressed="true">按业务</button><button data-view="person" aria-pressed="false">按人员汇总</button></div><div class="rates-filter"><span id="rates-label">验收年度</span>
  <button id="rates-year" popovertarget="rates-picker" aria-labelledby="rates-label rates-year">${year} 年 ▾</button>
  <div id="rates-picker" popover role="group" aria-label="选择验收年度"><div class="rates-pager">
  <button data-step="-1" aria-label="前十年">‹</button><strong></strong><button data-step="1" aria-label="后十年">›</button>
  </div><div class="rates-years"></div></div></div></header><div id="rates-body" aria-live="polite"></div>`;
 const trigger=panel.querySelector('#rates-year'),picker=panel.querySelector('#rates-picker'),body=panel.querySelector('#rates-body');
 function drawYears(){
  picker.querySelector('strong').textContent=decade+' – '+(decade+9);
  picker.querySelector('[data-step="-1"]').disabled=decade===2000;
  picker.querySelector('[data-step="1"]').disabled=decade===2190;
  picker.querySelector('.rates-years').innerHTML=Array.from({length:10},(_,i)=>`<button data-year="${decade+i}" aria-pressed="${decade+i===year}">${decade+i}</button>`).join('');
 }
 picker.addEventListener('beforetoggle',e=>{
  if(e.newState==='open'){decade=year-year%10;drawYears();}
 });
 picker.onclick=e=>{
  const button=e.target.closest('button');
  if(!button)return;
  if(button.dataset.step){decade+=10*Number(button.dataset.step);drawYears();return;}
  year=Number(button.dataset.year);
  trigger.textContent=year+' 年 ▾';
  picker.hidePopover();trigger.focus();load();
 };
 let byPerson=false, currentRows=null;
 function render(){
  body.innerHTML=currentRows.length ? '<p>工单按结单年度统计，每张只算一次。验收按检查发生年度统计，每次通过或退回都算一次。</p>'+inspectionTable(currentRows,byPerson)
   : '<p>该年度暂无验收记录</p>';
 }
 const modes=panel.querySelectorAll('[data-view]');
 for(const mode of modes)mode.onclick=()=>{
  byPerson=mode.dataset.view==='person';
  for(const button of modes)button.setAttribute('aria-pressed',String(button===mode));
  if(currentRows)render();
 };
 async function load(){
  const selected=year;
  currentRows=null;
  body.textContent='正在读取统计…';
  try {
   const rows=await api('service-rates?year='+selected);
   if(year!==selected || !panel.isConnected) return;
   currentRows=rows;render();
  } catch(error){if(year===selected) body.textContent=error.message;}
 }
 await load();
}

function reportChoice(label,lang='zh') {
 const [zh,en]=label.split(/\s*\/\s*/);
 return lang==='en' ? en : zh;
}

function equipmentFacts(fields,lang) {
 return '<dl class="repair-facts full">'+fields.filter(([,v])=>v!=null && v!=='').map(([label,v])=>
  `<div><dt>${esc(reportChoice(label,lang))}</dt><dd>${esc(v)}</dd></div>`).join('')+'</dl>';
}

function reportHeader(title,meta) {
 return `<header class="paper-heading"><img src="/nebo-logo.webp" alt="NEBO Mushrooms"><h2>${esc(title)}</h2><strong>${esc(meta)}</strong></header>`;
}

function workOrderDocument(rows,lang,title,sections) {
 return rows.map(row=>{
  const body=sections(row,lang).map(([heading,fields])=>{
   const cells=fields.map(([label,value,wide])=>`<div class="${wide?'paper-wide':''}"><dt>${esc(reportChoice(label,lang))}</dt><dd>${esc(value || '—')}</dd></div>`).join('');
   return `<section class="paper-section"><h3>${esc(reportChoice(heading,lang))}</h3><dl>${cells}</dl></section>`;
  }).join('');
  return `<article class="report-paper">${reportHeader(title,'#'+row.id)}${body}${serviceHistory(row,lang)}</article>`;
 }).join('');
}

function equipmentExport(title,rows,renderDocument,year='') {
 showModal('导出文档','<div class="document-tools"><label>文档语言<select id="export-language"><option value="zh">中文</option><option value="en">英文</option></select></label><button id="export-print" class="primary">打印或保存为 PDF</button></div><section id="equipment-document"></section>');
 const preview=modal.querySelector('#equipment-document');
 const language=modal.querySelector('#export-language');
 const schedulePrint=document.querySelector('#schedule-print-style');
 if(renderDocument===pmDocument){
  schedulePrint.media='print';
  modal.addEventListener('close',()=>{schedulePrint.media='not all';},{once:true});
 }
 function renderLanguage(lang) {
  const name=(year?year+' ':'')+reportChoice(title,lang);
  return rows.length ? renderDocument(rows,lang,name,year)
   : `<article class="report-paper">${reportHeader(name,year)}<p>${lang==='en'?'No records for this year.':'该年度暂无记录'}</p></article>`;
 }
 // Both translations occupy the same grid cell. Its tallest text determines the
 // row height at the current screen or print width, including wrapped notes.
 preview.innerHTML=renderLanguage('zh');
 const english=document.createElement('template');
 english.innerHTML=renderLanguage('en');
 const fieldSelector='h2, strong, h3, dt, dd, th, td, p, .pm-outcome';
 const translations=english.content.querySelectorAll(fieldSelector);
 preview.querySelectorAll(fieldSelector).forEach((field,index)=>{
  const original=field.textContent;
  const translated=translations[index].textContent;
  if(original===translated) return;
  const pair=document.createElement('span');
  pair.className='report-translations';
  for(const [lang,value] of [['zh',original],['en',translated]]){
   const text=document.createElement('span');
   text.lang=lang;
   text.textContent=value;
   pair.append(text);
  }
  field.replaceChildren(pair);
 });
 preview.lang=language.value;
 language.onchange=()=>{preview.lang=language.value;};
 const printButton=modal.querySelector('#export-print');
 printButton.onclick=async ()=>{
  printButton.disabled=true;
  try {
   await Promise.all([...preview.querySelectorAll('img')].map(img=>img.decode()));
   if(preview.isConnected && modal.open) window.print();
  } catch {notify('文档图片未加载完成，请重新打开导出文档后重试');}
  finally {printButton.disabled=false;}
 };
}

function equipmentPage(title,action,id) {
 content(`<div class="equipment-page"><header class="equipment-heading"><h1>维护和维修</h1>${action}</header>${equipmentTabs()}<section class="equipment-card" aria-label="${title}" id="${id}" aria-live="polite">正在读取记录…</section></div>`);
 bindEquipmentTabs();
}
function equipmentRecord(name,description,metadata,status,action,tone='') {
 return `<article class="equipment-record"><div><header><h3>${esc(name)}</h3><span class="badge ${tone}">${esc(status)}</span></header>
  ${description?`<p>${esc(description)}</p>`:''}<small class="record-meta">${metadata.filter(Boolean).map(v=>`<span>${esc(v)}</span>`).join('')}</small></div>${action}</article>`;
}
function equipmentToolbar(title,filters,tools='') {
 return `<header class="equipment-toolbar"><div class="equipment-list-controls"><h2>${title}</h2><div class="equipment-filters">${filters}</div></div><div class="equipment-tools">${tools}</div></header>`;
}
function yearTools(id,years,selected,button) {
 return `<div class="year-export"><label>年度<select id="${id}">${years.map(y=>`<option ${y===selected?'selected':''}>${y}</option>`).join('')}</select></label>${button}</div>`;
}

let equipmentSection = 'repairs';
function equipmentTabs() {
 const flags = state.user.repair_permissions;
 if (!(flags.repair || flags.verify)) return '';
 const counts = {maintenance:state.user.pm_pending,external:state.user.external_pending};
 return '<div class="equipment-tabs" aria-label="业务类型">'+
  [['repairs','维修工单'],['maintenance','预防性维护'],['external','第三方维护'],...(state.user.role==='manager'?[['registry','设备管理'],['rates','人员验收统计']]:[])].map(([key,label])=>
   `<button data-equipment-section="${key}" aria-pressed="${equipmentSection===key}">${label}${counts[key] ? ' · '+counts[key] : ''}</button>`).join('')+'</div>';
}
function bindEquipmentTabs() {
 revealTab(document.querySelector('.equipment-tabs [aria-pressed="true"]'));
 document.querySelectorAll('[data-equipment-section]').forEach(b=>b.onclick=()=>{
  equipmentSection=b.dataset.equipmentSection; repairsPage();
 });
}
async function repairsPage() {
 if(equipmentSection==='rates' && state.user.role==='manager') return showRates();
 if(equipmentSection==='registry' && state.user.role==='manager') return equipmentRegistryPage();
 if (equipmentSection==='external' && (state.user.repair_permissions.repair || state.user.repair_permissions.verify)) return externalMaintenancePage();
 if (equipmentSection==='maintenance' && (state.user.repair_permissions.repair || state.user.repair_permissions.verify)) return maintenancePage();
 equipmentSection='repairs';
 const rights = state.user.repair_permissions;
 const create = rights.create ? '<button class="primary" id="new-repair">＋ 报修</button>' : '';
 equipmentPage('维修工单',create,'repair-list');
 const list = document.querySelector('#repair-list');
 document.querySelector('#new-repair')?.addEventListener('click', event => chooseEquipment(event.currentTarget, rows=>repairForm('报修',
  equipmentSelect(rows) +
  field('地点','location','','text','maxlength="200"') +
  repairText('问题描述','issue'),'repair_create','提交工单')));
 try {
  const {orders,permissions} = await api('repairs');
  if (!list.isConnected) return;
  let closed = false;
  const currentYear=state.business_date.slice(0,4);
  const yearOf=r=>new Intl.DateTimeFormat('en',{timeZone:'America/Toronto',year:'numeric'}).format(new Date(r.created));
  const years=[...new Set([currentYear,...orders.map(yearOf)])].sort().reverse();
  let selectedYear=currentYear;
  function draw() {
   const rows = orders.filter(r => (r.status==='closed')===closed);
   const filters=[[false,'进行中'],[true,'已关闭']].map(([value,label]) =>
    `<button data-closed="${value}" aria-pressed="${closed===value}">${label} · ${orders.filter(r=>(r.status==='closed')===value).length}</button>`).join('');
   list.innerHTML=equipmentToolbar('工单列表',filters,yearTools('repair-year',years,selectedYear,'<button id="repair-print-year">导出年度记录</button>'))+
    (rows.map(r=>equipmentRecord(r.equipment,r.issue,[r.location,businessTime(r.created),r.created_by,handoffAssignee(r)],reviewStatus(r,repairStages),`<button data-repair="${r.id}">查看</button>`)).join('') || '<p class="empty">暂无工单</p>');
   enhanceLotPickers(list);
  }
  draw();
  list.onchange=e=>{if(e.target.id==='repair-year') selectedYear=e.target.value;};
  list.onclick = e => {
   if(e.target.closest('#repair-print-year')) return equipmentExport('年度维修记录 / Annual repair work orders',orders.filter(r=>yearOf(r)===selectedYear),repairDocument,selectedYear);
   const tab = e.target.closest('[data-closed]');
   if (tab) { closed=tab.dataset.closed==='true'; draw(); return; }
   const button = e.target.closest('[data-repair]');
   if (button) repairDetail(orders.find(r=>r.id===Number(button.dataset.repair)),permissions);
  };
 } catch(error) { if (list.isConnected) list.textContent=error.message; }
}

function repairSections(r,lang) {
 return [
  ['报修信息 / Request',[
   ['创建人 / Requested by',r.created_by],['创建日期 / Requested on',businessTime(r.created)],
   ['设备名称 / Equipment',r.equipment],['地点 / Location',r.location],
   ['问题描述 / Issue',r.issue,true]]],
  ['维修记录 / Repair',[
   ['维修人 / Repaired by',r.repaired_by],['维修日期 / Repaired on',r.repaired && businessTime(r.repaired)],
   ['维修内容 / Work performed',r.work,true],['原因分析 / Cause',r.cause,true],
   ['预防措施 / Preventive measures',r.prevention,true]]],
  ['验收记录 / Verification',[
   ['状态 / Status',reviewStatus(r,repairStages,lang)],
   ['检查人 / Verified by',r.verified_by],['验收日期 / Verified on',r.verified && businessTime(r.verified)]]]
 ];
}
function repairDocument(rows,lang,title) {
 return workOrderDocument(rows,lang,title,repairSections);
}
function repairFacts(r) {
 return equipmentFacts(repairSections(r,'zh').flatMap(([,fields])=>fields),'zh');
}
function repairDetail(r,rights) {
 const title='维修工单', details=repairFacts(r)+serviceHistory(r);
 const workLabel=r.review_owner?'登记返工':'登记维修';
 const submit = rights.repair && r.status==='open' && (!r.work_owner || r.work_owner===state.user.id), verify = mayReview(r,r.worker,rights.verify);
 showModal(title,details+'<div class="form-actions"><button id="print-repair">导出文档</button>'+
  transferButton(r)+rejectButton(verify)+(submit || verify ? `<button class="primary" id="advance-repair">${submit?workLabel:'验收'}</button>` : '')+'</div>');
 modal.querySelector('#print-repair').onclick=()=>equipmentExport('维修工单 / Repair work order',[r],repairDocument);
 bindReject(r,'repair_reject');
 bindTransfer(r,'repair');
 modal.querySelector('#advance-repair')?.addEventListener('click',()=>{
  modal.close();
  if (submit) serviceForm(r,workLabel,details+repairText('维修内容','work')+
   repairText('原因分析','cause')+repairText('预防措施','prevention'),
   'repair_submit','提交验收');
  else serviceForm(r,'验收工单',details,'repair_verify','验收通过并关闭');
 });
}

// Update the navigation reminder without re-rendering an employee's open form.
let checkingRepairTasks = false;
async function refreshRepairReminder() {
 const session = state?.csrf;
 const rights = state?.user.repair_permissions;
 if (!session || document.hidden || checkingRepairTasks || !(rights?.repair || rights?.verify)) return;
 checkingRepairTasks = true;
 try {
  if(page==='repairs' && !modal.open && state.business_date!==localDate()){
   await refresh();
   return;
  }
  const {count,pm_count,external_count} = await api('repair-pending');
  if (state?.csrf !== session || (state.user.repair_pending === count && state.user.pm_pending === pm_count && state.user.external_pending === external_count)) return;
  state.user.repair_pending = count;
  state.user.pm_pending = pm_count;
  state.user.external_pending = external_count;
  const nav = document.querySelector('[data-page="repairs"]');
  if (nav) {
   nav.querySelector('.repair-count')?.remove();
   if (count) {
    const mark = document.createElement('span');
    mark.className = 'repair-count'; mark.setAttribute('aria-label','我的待办'); mark.textContent = count;
    nav.append(mark);
   }
  }
  if (page==='repairs' && !modal.open) repairsPage();
 } catch { /* A later refresh retries the reminder when the connection returns. */ }
 finally { checkingRepairTasks = false; }
}
window.addEventListener('focus',refreshRepairReminder);
window.setInterval(refreshRepairReminder,60000);
