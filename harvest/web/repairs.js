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

let equipmentSection = 'repairs';
function equipmentTabs() {
 const flags = state.user.repair_permissions;
 if (!(flags.repair || flags.verify)) return '';
 const counts = {maintenance:state.user.pm_pending,external:state.user.external_pending};
 return '<div class="purchase-tabs pm-tabs" aria-label="设备管理">'+
  [['repairs','维修工单 / Repairs'],['maintenance','预防性维护 / Preventive maintenance'],['external','第三方维护 / External service']].map(([key,label])=>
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
 const create = rights.create ? '<button class="primary" id="new-repair">＋ 报修 / Request repair</button>' : '';
 content(heading('维修工单 / Repair work orders','设备维护和维修 / Equipment maintenance and repair',create) + equipmentTabs() +
  '<section class="card" id="repair-list" aria-live="polite">正在读取工单…</section>');
 bindEquipmentTabs();
 const list = document.querySelector('#repair-list');
 document.querySelector('#new-repair')?.addEventListener('click', () => repairForm('报修 / Request repair',
  field('设备名称 / Equipment','equipment','','text','maxlength="120"') +
  field('地点 / Location','location','','text','maxlength="200"') +
  repairText('问题描述 / Issue','issue'),'repair_create','提交工单 / Submit'));
 try {
  const {orders,permissions} = await api('repairs');
  if (!list.isConnected) return;
  let closed = false;
  function draw() {
   const rows = orders.filter(r => (r.status==='closed')===closed);
   list.innerHTML = `<div class="card-head"><h2>工单 / Orders</h2><div class="purchase-tabs">${[[false,'进行中 / Open'],[true,'已关闭 / Closed']].map(([value,label]) =>
    `<button data-closed="${value}" aria-pressed="${closed===value}">${label} · ${orders.filter(r=>(r.status==='closed')===value).length}</button>`).join('')}</div></div>` +
    (rows.map(r=>`<article class="purchase-row repair-row"><div><small>${esc(businessTime(r.created))} · ${esc(r.created_by)}</small><h3>${esc(r.equipment)}</h3><span class="muted">${esc(r.location)}</span></div><div><span class="badge ${r.status==='closed'?'recorded':'pending'}">${repairStages[r.status]}</span> <button data-repair="${r.id}">查看 / View</button></div></article>`).join('') || '<p class="empty">暂无工单 / No work orders</p>');
  }
  draw();
  list.onclick = e => {
   const tab = e.target.closest('[data-closed]');
   if (tab) { closed=tab.dataset.closed==='true'; draw(); return; }
   const button = e.target.closest('[data-repair]');
   if (button) repairDetail(orders.find(r=>r.id===Number(button.dataset.repair)),permissions);
  };
 } catch(error) { if (list.isConnected) list.textContent=error.message; }
}

function repairDetail(r,rights) {
 const facts = [
  ['设备名称 / Equipment',r.equipment],['地点 / Location',r.location],
  ['创建人 / Requested by',r.created_by],['创建日期 / Requested on',businessTime(r.created)],
  ['问题描述 / Issue',r.issue],['状态 / Status',repairStages[r.status]],
  ['维修人 / Repaired by',r.repaired_by],['维修日期 / Repaired on',r.repaired && businessTime(r.repaired)],
  ['维修内容 / Work performed',r.work],['原因分析 / Cause',r.cause],['预防措施 / Preventive measures',r.prevention],
  ['检查人 / Verified by',r.verified_by],['验收日期 / Verified on',r.verified && businessTime(r.verified)]
 ];
 const title = '维修工单 / Repair work order';
 const details = '<dl class="repair-facts full">'+facts.filter(([,v])=>v).map(([label,value])=>`<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`).join('')+'</dl>';
 const submit = rights.repair && r.status==='open', verify = rights.verify && r.status==='review' && r.worker!==state.user.id;
 showModal(title,details+'<div class="form-actions"><button id="print-repair">打印 / PDF</button>'+
  (submit || verify ? `<button class="primary" id="advance-repair">${submit?'登记维修 / Record repair':'验收 / Verify'}</button>` : '')+'</div>');
 modal.querySelector('#print-repair').onclick=()=>window.print();
 modal.querySelector('#advance-repair')?.addEventListener('click',()=>{
  modal.close();
  if (submit) repairForm('登记维修 / Record repair',details+repairText('维修内容 / Work performed','work')+
   repairText('原因分析 / Cause','cause')+repairText('预防措施 / Preventive measures','prevention'),
   'repair_submit','提交验收 / Submit for verification',r.id);
  else repairForm('验收工单 / Verify repair',details,'repair_verify','验收通过并关闭 / Accept and close',r.id);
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
