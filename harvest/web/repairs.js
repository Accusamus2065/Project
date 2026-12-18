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
function equipmentStatusTone(record) {
 if(lastServiceAction(record)?.kind==='reject') return 'needs-rework';
 return record.status==='review'?'awaiting-review':record.status==='closed'?'work-closed':'pm-current';
}
function serviceHistory(record,lang='zh') {
 if(!record.history?.length) return '';
 const text=label=>reportChoice(label,lang);
 const labels={request:'报修现场照片 / Issue photo',submit:'提交验收 / Submitted',reject:'退回返工 / Returned for rework',pass:'验收通过 / Accepted'};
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
 const file=values.camera?.size ? values.camera : values.photo;
 delete values.camera;
 delete values.photo;
 if(!file?.size) return values;
 let bitmap;
 try {bitmap=await createImageBitmap(file);}
 catch {throw Error('无法读取照片，请选择 JPG 或 PNG 格式');}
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
function servicePhotoInput(label='照片凭证') {
 return `<fieldset class="full service-photo-field"><legend>${label}（选填）</legend>
  <label>选择照片<input type="file" name="photo" accept="image/jpeg,image/png"></label>
  <label class="photo-camera">拍照<input type="file" name="camera" accept="image/*" capture="environment"></label></fieldset>`;
}
function bindPhotoInputs() {
 const form=modal.querySelector('form');
 for(const name of ['photo','camera']) form.elements[name].onchange=()=>{
  if(form.elements[name].files.length) form.elements[name==='camera'?'photo':'camera'].value='';
 };
}
function serviceForm(record,title,fields,action,button) {
 const upload=servicePhotoInput();
 formModal(title,fields+upload,action,{id:record.id,revision:record.history?.at(-1)?.id || 0},prepareServicePhoto);
 bindPhotoInputs();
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

function inspectionTable(rows, byPerson,lang='zh') {
 const label=value=>reportChoice(value,lang);
 const flowNames={repair:'维修工单 / Repair',pm:'预防性维护 / Preventive maintenance',external:'第三方维护 / External service'};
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
    html+=`<tr><th scope="row">${esc(records[0].name)}</th><td>${reportChoice('维修工单＋预防性维护 / Repair and preventive maintenance',lang)}</td>${cells(totals)}</tr>`;
   } else {
    html+=records.map(r=>`<tr><th scope="row">${esc(r.name)}</th><td>${reportChoice(flowNames[r.flow],lang)}</td>${cells(r)}</tr>`).join('');
   }
  }
  return html+'</tbody>';
 }
 return `<div class="table-wrap inspection-table" tabindex="0" role="region" aria-label="人员验收统计表"><table aria-label="人员验收统计">
  <thead><tr><th rowspan="2" scope="col">${label('人员 / Person')}</th><th rowspan="2" scope="col">${label('业务 / Service')}</th>
   <th colspan="4">${label('按工单统计 / Work orders')}</th><th colspan="5">${label('按验收次数统计 / Inspections')}</th></tr>
   <tr>${['完成单数 / Closed','首次通过单数 / First passes','首次通过率 / First-pass rate','返工单数 / Reworked','验收次数 / Inspections','通过次数 / Passed','退回次数 / Returned','通过率 / Pass rate','不通过率 / Rejection rate'].map(h=>`<th scope="col">${label(h)}</th>`).join('')}</tr></thead>
  ${group(rows.filter(r=>r.flow!=='external'),label('内部维修与维护 · 执行人 / Internal work · Performer'))}
  ${group(rows.filter(r=>r.flow==='external'),label('第三方维护 · 到场登记人 / External service · Visit recorded by'))}</table></div>`;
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
 const exportButton=document.createElement('button');
 exportButton.textContent='导出统计';
 panel.querySelector('.rates-heading').append(exportButton);
 exportButton.onclick=()=>equipmentExport('人员验收统计 / Staff inspection statistics',currentRows,
  (rows,lang,title)=>`<article class="report-paper inspection-paper">${reportHeader(title,reportChoice(byPerson?'按人员汇总 / By person':'按业务 / By service',lang))}
   <p>${reportChoice('工单按结单年度统计。每次验收按检查年度计入。 / Orders are counted by closure year. Each inspection is counted in the year it occurred.',lang)}</p>${inspectionTable(rows,byPerson,lang)}</article>`,{year,landscape:true});
 function render(){
  exportButton.disabled=false;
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
  currentRows=null;exportButton.disabled=true;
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

function reportHeader(title,meta,provisional=false) {
 return `<header class="paper-heading"><img src="/nebo-logo.webp" alt="NEBO Mushrooms"><h2>${esc(title)}</h2><strong${provisional?' data-bilingual="en"':''}>${esc(meta)}</strong></header>`;
}

// Keep each caption, update and its original evidence together in the exported document.
function loggedAction(event,person,time) {
 return Boolean(event && time && event.actor_name===person && businessTime(event.at)===businessTime(time));
}

function orderFields(fields,lang) {
 const cells=fields.filter(([,v])=>v!=null && v!=='').map(([label,value,wide])=>
  `<div class="${wide?'order-wide':''}"><dt>${esc(reportChoice(label,lang))}</dt><dd>${esc(value)}</dd></div>`);
 return cells.length?`<dl class="order-fields">${cells.join('')}</dl>`:'';
}

function orderReference(row,lang) {
 const prefix=row.provisional ? (lang==='en'?'Temp. ':'暂') : '';
 return prefix+'#'+(row.annual_number ?? row.id);
}

function orderEvent(row,event,lang,round) {
 const text=label=>reportChoice(label,lang);
 const {kind,note,photo_id}=event;
 const labels={
  request:'报修现场 / Issue reported',submit:round>1?'返工提交 / Rework submitted':'提交验收 / Submitted for inspection',
  reject:'退回返工 / Returned for rework',pass:'验收通过 / Accepted',
  transfer:event.transfer_role==='work'?'转交返工 / Rework reassigned':'转交复验 / Reinspection reassigned'
 };
 const fields=[];
 if(kind==='transfer') fields.push(['原负责人 / Previous assignee',event.from_name],['接手人 / New assignee',event.to_name]);
 if(event.deadline || (event.flow==='pm' && kind==='reject')) {
  fields.push([kind==='reject'||round>1?'返工期限 / Rework deadline':'首次提交期限 / Initial deadline',event.deadline||text('未记录 / Not recorded')]);
 }
 if(event.flow==='pm' && kind==='submit') {
  const timing={on_time:'按时 / On time',late:'逾期 / Late'};
  fields.push(['提交时效 / Timeliness',text(timing[event.timeliness]||'未记录 / Not recorded')]);
 }
 if(kind==='request') fields.push(['问题描述 / Issue',row.issue,true]);
 // Repair submissions are stored as one immutable three-field snapshot per round.
 const snapshot=kind==='submit' && event.flow==='repair' && note?.match(/^维修内容：([\s\S]*?)\n原因分析：([\s\S]*?)\n预防措施：([\s\S]*)$/);
 if(snapshot) {
  fields.push(['维修内容 / Work performed',snapshot[1],true],['原因分析 / Cause',snapshot[2],true],['预防措施 / Preventive measures',snapshot[3],true]);
 } else if(kind==='pass' && event.flow==='pm' && /^(频率合理|频率需调整)( · |$)/.test(note)) {
  const frequency=note.startsWith('频率合理')?'合理 / Suitable':'需调整 / Adjust';
  fields.push(['频率评估 / Frequency review',text(frequency)],['验收说明 / Inspection notes',note.replace(/^(频率合理|频率需调整)( · |$)/,''),true]);
 } else if(note) {
  const caption={reject:'退回原因 / Reason for return',transfer:'转交原因 / Reason for reassignment',pass:'验收说明 / Inspection notes'};
  fields.push([caption[kind]||'更新说明 / Update',note,true]);
 }
 if(event.delay_reason) fields.push([round>1?'返工延迟原因 / Rework delay reason':'延迟原因 / Delay reason',event.delay_reason,true]);
 const photo=photo_id ? `<figure><img src="/api/service-photo?id=${encodeURIComponent(photo_id)}" alt="${text('照片凭证 / Photo evidence')}">
   <figcaption><span class="photo-reference" data-bilingual="en">${esc(orderReference(row,lang))}</span> · <span class="photo-label">${text('照片 / Photo')}</span> ${esc(photo_id)}</figcaption></figure>` : '';
 return `<section class="order-event event-${esc(kind)}${photo?' with-photo':''}">
  <header><strong>${esc(text(labels[kind]))}</strong><span>${esc(event.actor_name)}</span><time>${esc(businessTime(event.at))}</time></header>
  ${photo}${orderFields(fields,lang)}
 </section>`;
}

function workOrderDocument(rows,lang,title,sections) {
 const text=label=>reportChoice(label,lang);
 return rows.map(row=>{
  const events=row.history||[];
  let round=0;
  const history=events.map(event=>{
   if(event.kind==='submit') round++;
   return orderEvent(row,event,lang,round);
  }).join('');
  const blocks=sections(row,lang).map(([heading,fields])=>{
   const body=orderFields(fields,lang);
   return body?`<section class="order-section"><h3>${esc(text(heading))}</h3>${body}</section>`:'';
  }).join('');
  return `<article class="report-paper order-paper">
   ${reportHeader(title,orderReference(row,lang),row.provisional)}
   <div class="order-name">${esc(row.equipment)}</div>
   ${blocks}
   ${history?`<h3>${text('更新与验收记录 / Updates and inspections')}</h3>${history}`:''}
  </article>`;
 }).join('');
}

// The standard form keeps every original field, without the event log or evidence.
function standardOrderDocument(rows,lang,title,sections) {
 return rows.map(row=>{
  const body=sections(row,lang).map(([heading,fields])=>{
   const cells=fields.map(([label,value,wide])=>`<div class="${wide?'paper-wide':''}"><dt>${esc(reportChoice(label,lang))}</dt><dd>${esc(value==null || value==='' ? '—' : value)}</dd></div>`).join('');
   return `<section class="paper-section"><h3>${esc(reportChoice(heading,lang))}</h3><dl>${cells}</dl></section>`;
  }).join('');
  return `<article class="report-paper standard-order"><div class="standard-frame"><div class="standard-form">${reportHeader(title,orderReference(row,lang),row.provisional)}${body}</div></div></article>`;
 }).join('');
}

// Measure the physical print area, independent of the scaled on-screen preview.
// Batch reads/writes across the year so each sizing pass needs only one layout.
function fitStandardForms(preview) {
 const forms=Array.from(preview.querySelectorAll('.standard-form'));
 if(!forms.length) return;
 for(const form of forms) {
  form.style.removeProperty('font-size');
  form.classList.remove('compact-form','dense-form');
 }
 const overflow=form=>form.scrollHeight>form.clientHeight || form.scrollWidth>form.clientWidth;
 let large=forms.filter(overflow);
 for(const form of large) form.classList.add('compact-form');
 large=large.filter(overflow);
 const sizes=large.map(form=>({form,low:0,high:12}));
 for(let i=0;i<7 && sizes.length;i++){
  for(const item of sizes) {
   item.size=(item.low+item.high)/2;
   item.form.classList.toggle('dense-form',item.size<7);
   item.form.style.fontSize=item.size+'pt';
  }
  for(const item of sizes) {
   if(overflow(item.form)) item.high=item.size;
   else item.low=item.size;
  }
 }
 for(const {form,low} of sizes) {
  form.classList.toggle('dense-form',low<7);
  form.style.fontSize=low+'pt';
 }
}

function scaleStandardPreview(preview) {
 const form=preview.querySelector('.standard-form');
 if(!form) return;
 const width=form.parentElement.getBoundingClientRect().width;
 const scale=Math.min(1,width/parseFloat(getComputedStyle(form).width));
 preview.style.setProperty('--form-scale',scale);
 preview.style.setProperty('--form-height',Math.ceil(form.offsetHeight*scale)+'px');
}

function equipmentTableExport(title,rows,columns,meta='') {
 equipmentExport(title,rows,(items,lang,name)=>{
  const headers=columns.map(([heading])=>`<th scope="col">${esc(reportChoice(heading,lang))}</th>`).join('');
  const body=items.map(item=>'<tr>'+columns.map(([,value])=>
   `<td>${esc(value(item,lang) ?? '')}</td>`).join('')+'</tr>').join('');
  return `<article class="report-paper">${reportHeader(name,meta)}<table class="schedule-grid"><thead><tr>${headers}</tr></thead><tbody>${body}</tbody></table></article>`;
 });
}
function annualRecords(records,yearOf,currentYear) {
 const groups=new Map();
 for(const row of records) {
  const key=yearOf(row);
  if(!/^\d{4}$/.test(key)) continue;
  if(!groups.has(key)) groups.set(key,[]);
  groups.get(key).push(row);
 }
 for(const rows of groups.values()) rows.sort((a,b)=>a.annual_number-b.annual_number);
 const years=[...groups.keys()].sort().reverse();
 const selected=groups.has(currentYear)?currentYear:years[0];
 return {groups,years,selected};
}

function equipmentExport(title,records,renderDocument,{year:fixedYear='',landscape=false,yearOf}={}) {
 const annual=yearOf && annualRecords(records,yearOf,state.business_date.slice(0,4));
 if(annual && !annual.years.length) {
  showModal('导出年度记录','<p class="empty">暂无可导出的年度记录</p>');
  return;
 }
 const yearOptions=grouped=>grouped.years.map(y=>
  `<option value="${y}"${y===grouped.selected?' selected':''}>${y} 年</option>`).join('');
 const yearField=annual ? `<label>导出年份<select id="export-year">${yearOptions(annual)}</select></label>` : '';
 const standardSections=renderDocument===repairDocument ? repairSections :
  renderDocument===externalDocument ? externalSections : null;
 // Quarterly schedules follow the planned date, even for work accepted the next year.
 const quarterly=renderDocument===pmDocument && annual &&
  annualRecords(records,t=>t.due.slice(0,4),state.business_date.slice(0,4));
 let activeYears=annual;
 const format=standardSections ?
  '<label>版式<select id="export-format"><option value="orders">详细版（含更新记录）</option><option value="standard">标准版（不含更新记录）</option></select></label>' :
  quarterly?'<label>版式<select id="export-format"><option value="orders">逐单分页</option><option value="quarter">季度汇总</option></select></label>':'';
 const quarterField=quarterly?`<label hidden>导出季度<select id="export-quarter">
  ${['第一季度','第二季度','第三季度','第四季度'].map((label,i)=>`<option value="${i+1}">${label}</option>`).join('')}</select></label>`:'';
 showModal(annual?'导出年度记录':'导出文档','<div class="document-tools">'+yearField+format+quarterField+'<label>文档语言<select id="export-language"><option value="both">中英对照</option><option value="zh">中文</option><option value="en">英文</option></select></label><button id="export-print" class="primary">打印或保存为 PDF</button></div><section id="equipment-document"></section>');
 const preview=modal.querySelector('#equipment-document');
 const yearSelect=modal.querySelector('#export-year');
 const language=modal.querySelector('#export-language');
 const schedulePrint=document.querySelector('#schedule-print-style');
 const layout=modal.querySelector('#export-format');
 const quarter=modal.querySelector('#export-quarter');
 const printButton=modal.querySelector('#export-print');
 const observer=standardSections ? new ResizeObserver(()=>scaleStandardPreview(preview)) : null;
 observer?.observe(preview);
 modal.addEventListener('close',()=>{
  observer?.disconnect();
  schedulePrint.media='not all';
 },{once:true});
 function drawPreview(){
  const summary=layout?.value==='quarter';
  const grouped=summary?quarterly:annual;
  if(grouped!==activeYears) {
   const previous=yearSelect.value;
   yearSelect.innerHTML=yearOptions(grouped);
   yearSelect.value=grouped.groups.has(previous)?previous:grouped.selected;
   yearSelect._syncPicker?.();
   activeYears=grouped;
  }
  const year=yearSelect?.value ?? fixedYear;
  const yearRows=grouped ? grouped.groups.get(year) : records;
  if(quarter) quarter.closest('label').hidden=!summary;
  const selectedQuarter=summary ? Number(quarter.value)||1 : null;
  const rows=selectedQuarter ? yearRows.filter(t=>pmScheduledQuarter(t)===selectedQuarter) : yearRows;
  const renderer=summary?pmQuarterDocument:renderDocument;
  printButton.disabled=!!selectedQuarter && !rows.length;
  schedulePrint.media=landscape || renderer===pmQuarterDocument?'print':'not all';
  function renderLanguage(lang) {
   const name=reportChoice(title,lang);
   if(selectedQuarter && !rows.length) return `<p class="empty">${lang==='en'?`No records for Q${selectedQuarter} ${year}.`:`${year} 年第 ${selectedQuarter} 季度暂无记录`}</p>`;
   if(layout?.value==='standard' && rows.length) {
    return standardOrderDocument(rows,lang,(year?year+' ':'')+name,standardSections);
   }
   return rows.length ? renderer(rows,lang,name,year)
    : `<article class="report-paper">${reportHeader(name,year)}<p>${lang==='en'?'No records.':'暂无记录'}</p></article>`;
  }
  // Align translated fields so the language selector can show either language or both.
  preview.innerHTML=renderLanguage('zh');
  const english=document.createElement('template');
  english.innerHTML=renderLanguage('en');
  const fieldSelector='h2, strong, h3, dt, dd, th, td, p, .photo-reference, .photo-label, .pm-outcome';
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
  if(year && rows.length && layout?.value!=='standard') preview.querySelectorAll('.paper-heading h2').forEach(h=>h.prepend(year+' '));
  function displayLanguage(){
   preview.lang=language.value==='both'?'zh':language.value;
   preview.dataset.language=language.value;
   if(layout?.value==='standard') {
    fitStandardForms(preview);
    scaleStandardPreview(preview);
   }
  }
  language.onchange=displayLanguage;displayLanguage();
  preview.scrollTop=0;
 }
 if(yearSelect) yearSelect.onchange=drawPreview;
 if(layout) layout.onchange=drawPreview;
 if(quarter) quarter.onchange=drawPreview;
 drawPreview();
 printButton.onclick=async ()=>{
  printButton.disabled=true;
  const selectors=[yearSelect,layout,quarter,language].filter(Boolean);
  for(const field of selectors) {field.disabled=true;field._syncPicker?.();}
  try {
   await Promise.all([...preview.querySelectorAll('img')].map(img=>img.decode()));
   if(preview.isConnected && modal.open) {
    if(layout?.value==='standard') fitStandardForms(preview);
    window.print();
   }
  } catch {notify('文档图片未加载完成，请重新打开导出文档后重试');}
  finally {
   printButton.disabled=false;
   for(const field of selectors) {field.disabled=false;field._syncPicker?.();}
  }
 };
}

const equipmentIcons = {repairs:'repairs',maintenance:'maintenance',external:'external',registry:'inventory',rates:'overview'};
function equipmentPage(title,action,id,exportAttr='') {
 const label=equipmentSection==='registry'?'导出设备清单':'导出年度记录';
 const exportButton=exportAttr?`<button class="equipment-export" ${exportAttr} aria-label="${label}（${esc(title)}）" disabled>${label}</button>`:'';
 const previous = tabPosition(document.querySelector('.equipment-tabs [aria-pressed="true"]'));
 content(`<div class="equipment-page"><div class="equipment-banner"><header class="equipment-heading"><div class="equipment-page-title"><span class="equipment-symbol">${navIcon(equipmentIcons[equipmentSection])}</span><h1>${esc(title)}</h1></div>${action}</header><div class="equipment-navigation">${equipmentTabs()}${exportButton}</div></div><section class="equipment-card" aria-label="${title}" id="${id}" aria-live="polite">正在读取记录…</section></div>`);
 bindEquipmentTabs(previous);
}
function bindEquipmentExport(panel,onExport) {
 const button=panel.parentElement.querySelector('.equipment-export');
 button.onclick=onExport;
 button.disabled=false;
}
function equipmentList(columns, rows, empty) {
 if (!rows.length) return `<p class="empty">${esc(empty)}</p>`;
 return `<div class="service-list">
  <div class="service-columns" aria-hidden="true"><span>${columns[0]}</span><span>${columns[1]}</span><span>状态</span><span>操作</span></div>
  ${rows.join('')}</div>`;
}
function equipmentRecord(name,description,metadata,status,action,tone='') {
 const [primary,...secondary]=metadata;
 return `<article class="equipment-record">
  <div class="service-subject"><h3>${esc(name)}</h3>${description?`<p>${esc(description)}</p>`:''}</div>
  <div class="service-info">${esc(primary)}${secondary.filter(Boolean).map(v=>`<small>${esc(v)}</small>`).join('')}</div>
  <span class="badge ${tone}">${esc(status)}</span>${action || '<span class="service-no-action">—</span>'}
 </article>`;
}
function equipmentToolbar(title,filters,tools='') {
 return `<header class="equipment-toolbar"><div class="equipment-list-controls"><h2>${title}</h2><div class="equipment-filters">${filters}</div></div><div class="equipment-tools">${tools}</div></header>`;
}
let equipmentSection = 'repairs';
function equipmentTabs() {
 const flags = state.user.repair_permissions;
 if (!(flags.repair || flags.verify)) return '';
 const counts = {maintenance:state.user.pm_pending,external:state.user.external_pending};
 return '<div class="equipment-tabs" aria-label="业务类型">'+
  [['repairs','维修工单'],['maintenance','预防性维护'],['external','第三方维护'],...(state.user.role==='manager'?[['registry','设备管理'],['rates','人员验收统计']]:[])].map(([key,label])=>
   `<button data-equipment-section="${key}" aria-pressed="${equipmentSection===key}">${navIcon(equipmentIcons[key])}${label}${counts[key] ? `<span class="equipment-tab-count">${counts[key]}</span>` : ''}</button>`).join('')+'</div>';
}
function bindEquipmentTabs(previous) {
 revealTab(document.querySelector('.equipment-tabs [aria-pressed="true"]'), previous, document.querySelector('.equipment-page > .equipment-card'));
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
 equipmentPage('维修工单',create,'repair-list','id="repair-print-year"');
 const list = document.querySelector('#repair-list');
 document.querySelector('#new-repair')?.addEventListener('click', event => chooseEquipment(event.currentTarget, rows=>{
  formModal('报修',
  equipmentSelect(rows) +
  field('地点','location','','text','maxlength="200"') +
  repairText('问题描述','issue')+servicePhotoInput('问题现场照片'),'repair_create',{},prepareServicePhoto);
  bindPhotoInputs();
  modal.querySelector('[type=submit]').textContent='提交工单';
 }));
 try {
  const {orders,permissions} = await api('repairs');
  if (!list.isConnected) return;
  let closed = false;
  function draw() {
   const rows = orders.filter(r => (r.status==='closed')===closed);
   const filters=[[false,'进行中'],[true,'已关闭']].map(([value,label]) =>
    `<button data-closed="${value}" aria-pressed="${closed===value}">${label} · ${orders.filter(r=>(r.status==='closed')===value).length}</button>`).join('');
   list.innerHTML=equipmentToolbar('工单列表',filters)+
    equipmentList(['设备 / 故障描述','报修信息'],rows.map(r=>equipmentRecord(
     r.equipment,r.issue,[r.location || r.created_by,[r.location && r.created_by,businessTime(r.created)].filter(Boolean).join(' · '),handoffAssignee(r)],
     reviewStatus(r,repairStages),`<button data-repair="${r.id}">查看</button>`,equipmentStatusTone(r)
    )),'暂无工单');
   enhanceLotPickers(list);
  }
  draw();
  bindEquipmentExport(list,()=>equipmentExport('年度维修记录 / Annual repair work orders',orders,repairDocument,{yearOf:r=>r.annual_year}));
  list.onclick = e => {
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
 return workOrderDocument(rows,lang,title,r=>{
  const events=r.history||[];
  const requestEvent=events.find(h=>h.kind==='request');
  const requested=loggedAction(requestEvent,r.created_by,r.created);
  const latest=events.findLast(h=>h.kind==='submit');
  const matches=latest && latest.note===`维修内容：${r.work}\n原因分析：${r.cause}\n预防措施：${r.prevention}`
   && loggedAction(latest,r.repaired_by,r.repaired);
  const verified=events.some(h=>h.kind==='pass' && loggedAction(h,r.verified_by,r.verified));
  const [,repair,verification]=repairSections(r,lang);
  const request=['工单信息 / Work order',[
   ['状态 / Status',reviewStatus(r,repairStages,lang)],['地点 / Location',r.location],
   ['报修人 / Requested by',requested?null:r.created_by],['报修时间 / Requested on',requested?null:businessTime(r.created)],
   ['问题描述 / Issue',requestEvent?null:r.issue,true]
  ]];
  // Older orders can have work or verification details without corresponding events.
  return [request,...(matches?[]:[repair]),...(verified?[]:[[verification[0],verification[1].slice(1)]])];
 });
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
