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
  return `<article class="report-paper">${reportHeader(title,'#'+row.id)}${body}</article>`;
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
 const fieldSelector='h2, strong, h3, dt, dd, th, td, p';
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
 modal.querySelector('#export-print').onclick=()=>window.print();
}

function equipmentPage(title,action,id) {
 content(`<div class="equipment-page"><header class="equipment-heading"><h1>维护和维修</h1>${action}</header>${equipmentTabs()}<section class="equipment-card" aria-label="${title}" id="${id}" aria-live="polite">正在读取记录…</section></div>`);
 bindEquipmentTabs();
}
function equipmentRecord(name,description,metadata,status,action) {
 return `<article class="equipment-record"><div><header><h3>${esc(name)}</h3><span class="badge">${esc(status)}</span></header>
  ${description?`<p>${esc(description)}</p>`:''}<small>${metadata.filter(Boolean).map(esc).join(' · ')}</small></div>${action}</article>`;
}
function equipmentToolbar(title,filters,tools='') {
 return `<header class="equipment-toolbar"><div class="equipment-list-controls"><h2>${title}</h2><div class="equipment-filters">${filters}</div></div><div class="equipment-tools">${tools}</div></header>`;
}
function yearTools(id,years,selected,button) {
 return `<label>年度<select id="${id}">${years.map(y=>`<option ${y===selected?'selected':''}>${y}</option>`).join('')}</select></label>${button}`;
}

let equipmentSection = 'repairs';
function equipmentTabs() {
 const flags = state.user.repair_permissions;
 if (!(flags.repair || flags.verify)) return '';
 const counts = {maintenance:state.user.pm_pending,external:state.user.external_pending};
 return '<div class="equipment-tabs" aria-label="业务类型">'+
  [['repairs','维修工单'],['maintenance','预防性维护'],['external','第三方维护']].map(([key,label])=>
   `<button data-equipment-section="${key}" aria-pressed="${equipmentSection===key}">${label}${counts[key] ? ' · '+counts[key] : ''}</button>`).join('')+'</div>';
}
function bindEquipmentTabs() {
 document.querySelectorAll('[data-equipment-section]').forEach(b=>b.onclick=()=>{
  equipmentSection=b.dataset.equipmentSection; repairsPage();
 });
}
async function repairsPage() {
 if (equipmentSection==='external' && (state.user.repair_permissions.repair || state.user.repair_permissions.verify)) return externalMaintenancePage();
 if (equipmentSection==='maintenance' && (state.user.repair_permissions.repair || state.user.repair_permissions.verify)) return maintenancePage();
 equipmentSection='repairs';
 const rights = state.user.repair_permissions;
 const create = rights.create ? '<button class="primary" id="new-repair">＋ 报修</button>' : '';
 equipmentPage('维修工单',create,'repair-list');
 const list = document.querySelector('#repair-list');
 document.querySelector('#new-repair')?.addEventListener('click', () => repairForm('报修',
  field('设备名称','equipment','','text','maxlength="120"') +
  field('地点','location','','text','maxlength="200"') +
  repairText('问题描述','issue'),'repair_create','提交工单'));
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
    (rows.map(r=>equipmentRecord(r.equipment,r.issue,[r.location,businessTime(r.created),r.created_by],reportChoice(repairStages[r.status]),`<button data-repair="${r.id}">查看</button>`)).join('') || '<p class="empty">暂无工单</p>');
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
   ['状态 / Status',reportChoice(repairStages[r.status],lang)],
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
 const title='维修工单', details=repairFacts(r);
 const submit = rights.repair && r.status==='open', verify = rights.verify && r.status==='review' && r.worker!==state.user.id;
 showModal(title,details+'<div class="form-actions"><button id="print-repair">导出文档</button>'+
  (submit || verify ? `<button class="primary" id="advance-repair">${submit?'登记维修':'验收'}</button>` : '')+'</div>');
 modal.querySelector('#print-repair').onclick=()=>equipmentExport('维修工单 / Repair work order',[r],repairDocument);
 modal.querySelector('#advance-repair')?.addEventListener('click',()=>{
  modal.close();
  if (submit) repairForm('登记维修',details+repairText('维修内容','work')+
   repairText('原因分析','cause')+repairText('预防措施','prevention'),
   'repair_submit','提交验收',r.id);
  else repairForm('验收工单',details,'repair_verify','验收通过并关闭',r.id);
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
