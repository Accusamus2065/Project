'use strict';
const purchaseStates = {pending:'待审批',approved:'待采购',declined:'已驳回',closed:'已采购'};

const purchaseOpen = order => order.status === 'pending' || order.status === 'approved';

function purchaseBadge(order) {
 return `<span class="purchase-status ${esc(order.status)}">${purchaseStates[order.status]}</span>`;
}

function purchaseRow(order, level) {
 const action = level === 'manage' && purchaseOpen(order)
  ? (order.status === 'pending' ? '审批' : '登记') : '查看详情';
 return `<article class="purchase-row">
  <div class="purchase-item"><h3>${esc(order.item)}</h3>
   ${order.specs ? `<small>${esc(order.specs)}</small>` : ''}</div>
  <div class="purchase-person"><span>申请人</span>${esc(order.created_by)}<small>${esc(order.created.slice(0,10))}</small></div>
  <div class="purchase-quantity"><span>申请数量</span>${esc(order.requested)}</div>
  <div class="purchase-date"><span>需要到货</span>${esc(order.due)}</div>
  ${purchaseBadge(order)}
  <button data-order="${order.id}" aria-label="${action} · ${esc(order.item)}">${action}</button>
 </article>`;
}

async function purchasesPage() {
 content(`<div class="purchase-page">
  <div class="equipment-banner">
   <header class="equipment-heading">
    <div class="equipment-page-title"><span class="equipment-symbol">${navIcon('purchases')}</span><h1>采购管理</h1></div>
    <button class="primary" id="purchase-add">＋ 采购申请</button>
   </header>
   <div class="purchase-tabs" role="group" aria-label="采购单筛选"></div>
  </div>
  <section id="purchase-list" class="card" aria-label="采购单" aria-live="polite">正在读取采购单…</section>
 </div>`);
 const list = document.querySelector('#purchase-list');
 const tabs = document.querySelector('.purchase-tabs');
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
  const groups = {
   open: data.orders.filter(purchaseOpen),
   done: data.orders.filter(order => !purchaseOpen(order))
  };
  tabs.innerHTML = [['open','进行中'],['done','已结束']].map(([key,label]) =>
   `<button data-filter="${key}">${label}<span>${groups[key].length}</span></button>`).join('');
  function draw(filter) {
   for (const tab of tabs.children) tab.setAttribute('aria-pressed', String(tab.dataset.filter === filter));
   const rows = groups[filter];
   list.innerHTML = rows.length ? `
    <div class="purchase-columns" aria-hidden="true"><span>物品 / 规格</span><span>申请人 / 日期</span><span>申请数量</span><span>需要到货</span><span>状态</span><span>操作</span></div>
    <div class="purchase-orders">${rows.map(order => purchaseRow(order,data.level)).join('')}</div>`
    : `<p class="empty">${filter === 'open' ? '暂无进行中的采购单' : '暂无已结束的采购单'}</p>`;
  }
  draw('open');
  tabs.onclick = e => {
   const tab = e.target.closest('[data-filter]');
   if (tab && tab.getAttribute('aria-pressed') !== 'true') draw(tab.dataset.filter);
  };
  list.onclick=e=>{
   const button=e.target.closest('[data-order]');
   if(button) purchaseDetail(data.orders.find(r=>r.id===Number(button.dataset.order)),data);
  };
 } catch(err) { if(list.isConnected) list.textContent=err.message; }
}

function purchaseDetail(r,data) {
 const facts=[['申请人',r.created_by],['申请时间',r.created],['申请数量',r.requested],['需要到货日期',r.due],['规格说明',r.specs],
  ['采购类别',r.category],['审批人',r.reviewer],['审批时间',r.reviewed],['驳回原因',r.reason],['实购数量',r.bought],['实际金额',r.cents==null?null:cash(r.cents)],['采购人',r.buyer],['结单人',r.recorder],['结单时间',r.closed]];
 const details=`<div class="purchase-facts full">${facts.filter(([,v])=>v!=null&&v!=='').map(([k,v])=>`<div class="${['规格说明','驳回原因'].includes(k)?'full':''}"><small>${k}</small><span>${esc(String(v).replace(/^(\d{4}-\d\d-\d\d)T/,'$1 '))}</span></div>`).join('')}</div>`;
 const title=esc(r.item)+' '+purchaseBadge(r);
 if(data.level==='manage'&&r.status==='pending'){
  showModal(title,details+'<div class="form-actions"><button id="decline-purchase">驳回申请</button><button class="primary" id="approve-purchase">同意采购</button></div>');
  document.querySelector('#approve-purchase').onclick=()=>{modal.close();formModal('同意采购 · '+esc(r.item),`<label class="full purchase-category">采购类别<select required name="category"><option value="">选择类别</option>${data.categories.map(c=>`<option>${esc(c)}</option>`).join('')}</select></label>`,'purchase_approve',{id:r.id});};
  document.querySelector('#decline-purchase').onclick=()=>{modal.close();formModal('驳回申请 · '+esc(r.item),'<label class="full purchase-specs">原因（选填）<textarea name="reason" maxlength="500"></textarea></label>','purchase_decline',{id:r.id});};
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
