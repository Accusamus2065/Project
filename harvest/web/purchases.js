'use strict';
const purchaseStates = {pending:'待审批',approved:'待采购',declined:'已驳回',closed:'已采购'};

async function purchasesPage() {
 const buttons = '<button class="primary" id="purchase-add">＋ 采购申请</button>';
 content(heading('采购管理','跟进采购申请、审批与实际支出。',buttons) + '<section id="purchase-list" class="card" aria-live="polite">正在读取采购单…</section>');
 const list = document.querySelector('#purchase-list');
 document.querySelector('#purchase-add').onclick = () => {
  formModal('采购申请',
  field('物品名称','item','','text','maxlength="120"') + field('申请数量','requested','','number','min="1" step="1"') +
  field('需要到货日期','due','','date') + '<label class="full purchase-specs"><span>规格说明 <small>选填</small></span><textarea name="specs" rows="3" maxlength="500" placeholder="例如：M8 × 30 mm，不锈钢，每盒 50 枚"></textarea></label>', 'purchase_create');
  modal.querySelector('.form-grid').classList.add('purchase-request-fields');
  modal.querySelector('[type=submit]').textContent='提交申请';
 };
 try {
  const data = await api('purchases');
  if(!list.isConnected) return;
  let filter='open';
  function draw() {
   const open=r=>r.status==='pending'||r.status==='approved';
   const rows=data.orders.filter(r=>open(r)===(filter==='open'));
   list.innerHTML=`<div class="card-head"><h2>采购单</h2><div class="purchase-tabs">${[['open','进行中'],['done','已结束']].map(([key,label])=>`<button data-filter="${key}" aria-pressed="${key===filter}">${label} · ${data.orders.filter(r=>open(r)===(key==='open')).length}</button>`).join('')}</div></div>
    ${rows.map(r=>`<article class="purchase-row"><div><small>${esc(r.created.slice(0,10))} · ${esc(r.created_by)}</small><h3>${esc(r.item)}</h3><span class="muted">申请 ${r.requested} · 需要到货 ${esc(r.due)}</span></div><div><span class="badge ${open(r)?'pending':'recorded'}">${purchaseStates[r.status]}</span> <button data-order="${r.id}">${data.level==='manage'&&open(r)? r.status==='pending'?'审批':'登记':'查看详情'}</button></div></article>`).join('')||'<p class="empty">暂无采购单</p>'}`;
  }
  draw();
  list.onclick=e=>{
   const toggle=e.target.closest('[data-filter]');
   if(toggle){filter=toggle.dataset.filter; draw();return;}
   const button=e.target.closest('[data-order]');
   if(button) purchaseDetail(data.orders.find(r=>r.id===Number(button.dataset.order)),data);
  };
 } catch(err) { if(list.isConnected) list.textContent=err.message; }
}

function purchaseDetail(r,data) {
 const facts=[['申请人',r.created_by],['申请时间',r.created],['申请数量',r.requested],['需要到货日期',r.due],['规格说明',r.specs],
  ['采购类别',r.category],['审批人',r.reviewer],['审批时间',r.reviewed],['驳回原因',r.reason],['实购数量',r.bought],['实际金额',r.cents==null?null:cash(r.cents)],['采购人',r.buyer],['结单人',r.recorder],['结单时间',r.closed]];
 const details=`<div class="purchase-facts full">${facts.filter(([,v])=>v!=null&&v!=='').map(([k,v])=>`<div><small>${k}</small><span>${esc(String(v).replace(/^(\d{4}-\d\d-\d\d)T/,'$1 '))}</span></div>`).join('')}</div>`;
 const title=esc(r.item)+' · '+purchaseStates[r.status];
 if(data.level==='manage'&&r.status==='pending'){
  showModal(title,details+'<div class="form-actions"><button id="decline-purchase">驳回申请</button><button class="primary" id="approve-purchase">同意采购</button></div>');
  document.querySelector('#approve-purchase').onclick=()=>{modal.close();formModal('同意采购 · '+esc(r.item),`<label>采购类别<select required name="category"><option value="">选择类别</option>${data.categories.map(c=>`<option>${esc(c)}</option>`).join('')}</select></label>`,'purchase_approve',{id:r.id});};
  document.querySelector('#decline-purchase').onclick=()=>{modal.close();formModal('驳回申请 · '+esc(r.item),'<label class="full">原因（选填）<textarea name="reason" maxlength="500"></textarea></label>','purchase_decline',{id:r.id});};
 } else if(data.level==='manage'&&r.status==='approved'){
  formModal(title,details+field('实购数量','bought',r.requested,'number','min="1" step="1"')+
   field('实际金额（CAD）','amount','','number','min="0" step="0.01"')+
   `<label class="full">实际采购人<select name="buyer_id" required><option value="">请选择员工</option>${data.buyers.map(b=>`<option value="${b.id}">${esc(b.name)}（${esc(b.username)}）</option>`).join('')}</select></label>`+
   '<label class="full">采购凭证<span class="purchase-upload"><input type="file" aria-label="采购凭证" name="file" accept="image/jpeg,image/png,application/pdf" required><span class="purchase-file-action">选择凭证</span><span class="purchase-filename" aria-live="polite">未选择文件</span></span><small>小票照片或发票 · JPG、PNG、PDF · 最多 5 MB</small></label>',
   'purchase_close',{id:r.id},async values=>{
    const file=values.file;
    if(!file.size||file.size>5000000) throw Error('请选择 5 MB 以内的采购凭证');
    values.file=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result.split(',')[1]);reader.onerror=()=>reject(Error('读取凭证失败'));reader.readAsDataURL(file);});
    return values;
   });
  const receipt = modal.querySelector('[name=file]');
  receipt.onchange = () => {
   const file = receipt.files[0];
   modal.querySelector('.purchase-filename').textContent = file ? file.name : '未选择文件';
   modal.querySelector('.purchase-file-action').textContent = file ? '更换凭证' : '选择凭证';
  };
  modal.querySelector('[type=submit]').textContent='确认采购并结单';
 } else {
  showModal(title,details+(r.receipt?`<div class="form-actions"><a href="/api/purchase-receipt?id=${r.id}" download>下载采购凭证</a></div>`:''));
 }
}
