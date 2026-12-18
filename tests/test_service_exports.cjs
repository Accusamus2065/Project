const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ctx = vm.createContext({window:{addEventListener(){},setInterval(){}}});
const source = file=>fs.readFileSync('harvest/web/'+file,'utf8');
const app=source('app.js');
vm.runInContext(app.slice(app.indexOf('const esc ='),app.indexOf('function storageSize')),ctx);
for(const file of ['repairs.js','maintenance.js','external-maintenance.js']) vm.runInContext(source(file),ctx);
const at='2026-12-10T18:00:00.001Z';
const event=(kind,note,extra={})=>({flow:'repair',kind,note,at,actor_name:'王明',...extra});
const record={
 id:14,equipment:'清洗机',created:at,created_by:'王明',location:'清洗间',status:'closed',issue:'<漏水>',
 repaired:'2026-12-10T18:00:00.002Z',repaired_by:'王明',verified:at,verified_by:'李华',
 work:'重新密封',cause:'密封圈变形',prevention:'定期检查',
 history:[
  event('request','',{photo_id:21}),
  event('submit','首次处理',{photo_id:22}),
  event('reject','仍有水珠',{photo_id:23}),
  event('transfer','轮班',{transfer_role:'work',from_name:'刘芳',to_name:'王明'}),
  event('submit','维修内容：重新密封\n原因分析：密封圈变形\n预防措施：定期检查'),
  event('pass','通水测试合格',{actor_name:'李华',photo_id:24})
 ]
};
const empty={id:15,equipment:'风机',status:'open',created:at,created_by:'王明',issue:'异响',history:[]};
const doc=ctx.repairDocument([record,empty],'zh','维修工单');
assert.equal(doc.match(/<article/g).length,2);
assert.equal(doc.match(/重新密封/g).length,1);
assert.equal(doc.match(/<figure>/g).length,4);
assert.match(doc,/&lt;漏水&gt;/);
assert.match(doc,/刘芳[\s\S]*王明[\s\S]*轮班/);
assert.match(doc,/返工提交/);
const rejection=doc.split('event-reject')[1].split('</section>')[0];
assert.match(rejection,/仍有水珠/);
assert.match(rejection,/service-photo\?id=23"/);
assert.doesNotMatch(doc.split('#15')[1],/维修内容|更新与验收记录|<dd>—/);
const legacy=ctx.repairDocument([{...record,history:[]}],'en','Repair');
assert.match(legacy,/Work performed/);
assert.match(legacy,/重新密封/);
assert.match(legacy,/Verified by/);
const task={...empty,category:'清洗',due:'2026-12-01',interval:1,unit:'months',content:'冲洗',
 history:[event('submit','初检',{flow:'pm',timeliness:'late',deadline:'2026-12-06',delay_reason:'停电'}),
 event('reject','重做',{flow:'pm',deadline:'2026-12-13',photo_id:31})]};
const pm=ctx.pmDocument([task],'en','PM');
for(const value of ['1 month<','2026-12-06','2026-12-13','停电','Late','Rework deadline','重做','id=31'])assert.ok(pm.includes(value),value);
assert.match(ctx.pmQuarterDocument([task],'zh','年度','2026'),/schedule-quarter/);
const external=ctx.externalDocument([{...empty,status:'booked',report_received:false}],'en','Service');
assert.match(external,/Receipt unconfirmed/);
assert.equal(external.match(/风机/g).length,1);
console.log('Service exports: multiple orders, evidence, transfers, rework, legacy records, PM and external service passed');

for (const lang of ['zh','en']) {
 const standard=ctx.standardOrderDocument([record,empty],lang,'2026',ctx.repairSections);
 assert.equal(standard.match(/<article/g).length,2);
 assert.equal(standard.match(/class="paper-section"/g).length,6);
 assert.equal(standard.match(/<dt>/g).length,26);
 assert.match(standard,/重新密封/);
 assert.match(standard,/&lt;漏水&gt;/);
 assert.match(standard,/<dd>—<\/dd>/);
 assert.doesNotMatch(standard,/仍有水珠|通水测试合格|轮班|service-photo|order-event|首次处理/);
 const service=ctx.standardOrderDocument([{...record,report_received:true,appointment:'2026-12-02T12:00'}],lang,'2026',ctx.externalSections);
 assert.equal(service.match(/<dt>/g).length,13);
 assert.ok(service.includes(lang==='zh'?'已确认收到':'Receipt confirmed'));
 assert.match(service,/2026-12-02 12:00/);
 assert.doesNotMatch(service,/仍有水珠|通水测试合格|轮班|service-photo|order-event|首次处理/);
}
console.log('Standard repair and external service forms retain original fields without event history');

const dated=[3,1,2].map((n,i)=>({...record,id:100+i,annual_year:'2026',annual_number:n,
 due:'2026-01-0'+i,unit:'months',interval:1,remind_on:'2026-06-0'+i,category:'清洗'}));
const ordered=ctx.annualRecords(dated,r=>r.annual_year,'2026').groups.get('2026');
const formIds=html=>Array.from(html.matchAll(/<strong>#(\d+)<\/strong>/g),m=>Number(m[1]));
for(const render of [ctx.repairDocument,ctx.pmDocument,ctx.externalDocument]){
 const html=render(ordered,'zh','年度');
 assert.deepEqual(formIds(html),[1,2,3]);
 assert.match(html,/<figcaption><span class="photo-reference" data-bilingual="en">#1<\/span> ·/);
 assert.doesNotMatch(html,/#10[012]<\/span> ·/);
}
for(const sections of [ctx.repairSections,ctx.externalSections])
 assert.deepEqual(formIds(ctx.standardOrderDocument(ordered,'zh','年度',sections)),[1,2,3]);
assert.deepEqual(dated.map(r=>r.id),[100,101,102]);
assert.equal(ctx.orderReference({annual_number:4,provisional:true},'zh'),'暂#4');

const yearly=[{...record,equipment:'当年设备',year:'2026'},{...empty,equipment:'往年设备',year:'2024'}];
const yearOf=r=>r.year;
const grouped=ctx.annualRecords([...yearly,yearly[0]],yearOf,'2024');
assert.deepEqual([...grouped.years],['2026','2024']);
assert.equal(grouped.selected,'2024');
assert.equal(grouped.groups.get('2026').length,2);
assert.equal(ctx.annualRecords(yearly,yearOf,'2025').selected,'2026');

const preview={dataset:{},querySelectorAll:()=>[],querySelector:()=>null};
const controls={'#equipment-document':preview,'#export-language':{value:'en'},'#export-format':{value:'orders'},
 '#export-year':{value:'2026'},'#export-print':{}};
let dialog;
Object.assign(ctx,{
 state:{business_date:'2026-12-16'},
 showModal:(title,html)=>{dialog=html;},
 modal:{querySelector:key=>controls[key],addEventListener(){}},
 document:{querySelector:()=>({}),createElement:()=>({content:preview})},
 ResizeObserver:class {observe(){}}
});
ctx.equipmentExport('年度',yearly,ctx.repairDocument,{yearOf});
assert.match(dialog,/value="2026" selected/);
assert.doesNotMatch(dialog,/2025/);
assert.match(preview.innerHTML,/当年设备/);
assert.doesNotMatch(preview.innerHTML,/往年设备/);
controls['#export-format'].value='standard';
controls['#export-year'].value='2024';
controls['#export-year'].onchange();
assert.match(preview.innerHTML,/standard-order/);
assert.match(preview.innerHTML,/2024 年度/);
assert.match(preview.innerHTML,/往年设备/);
assert.doesNotMatch(preview.innerHTML,/当年设备/);
assert.equal(preview.dataset.language,'en');
ctx.equipmentExport('年度',[],ctx.pmDocument,{yearOf});
assert.match(dialog,/暂无可导出的年度记录/);
assert.doesNotMatch(dialog,/export-print/);

const quarterLabel={};
const quarter=controls['#export-quarter']={value:'1',closest:()=>quarterLabel};
const layout=controls['#export-format'];
layout.value='orders';
controls['#export-year'].value='2026';
const scheduled=['2026-03-31','2026-04-01','2026-07-01','2026-10-01','2025-04-01'].map((due,i)=>
 ({...task,due,id:i+1,equipment:'测试设备'+i}));
ctx.equipmentExport('年度',scheduled,ctx.pmDocument,{yearOf:t=>t.due.slice(0,4)});
assert.doesNotMatch(dialog,/全部季度/);
assert.match(dialog,/第一季度.*第二季度.*第三季度.*第四季度/);
assert.equal(quarterLabel.hidden,true);
assert.match(preview.innerHTML,/初检/);
layout.value='quarter';layout.onchange();
assert.equal(quarterLabel.hidden,false);
assert.equal(preview.innerHTML.match(/schedule-quarter/g).length,1);
assert.doesNotMatch(preview.innerHTML,/初检|停电|重做|schedule-history|service-photo|测试设备4/);
for(let i=0;i<4;i++){
 quarter.value=String(i+1);quarter.onchange();
 assert.deepEqual(preview.innerHTML.match(/测试设备\d/g),['测试设备'+i]);
}
controls['#export-year'].value='2025';controls['#export-year'].onchange();
assert.match(preview.innerHTML,/暂无记录/);
assert.equal(controls['#export-print'].disabled,true);
quarter.value='2';quarter.onchange();
assert.match(preview.innerHTML,/测试设备4/);
assert.equal(controls['#export-print'].disabled,false);
layout.value='orders';layout.onchange();
assert.equal(quarterLabel.hidden,true);
assert.match(preview.innerHTML,/初检/);
console.log('PM summaries filter by scheduled year and quarter, with history only on detailed pages');

const crossYear={...task,due:'2026-11-27',worked:'2026-11-28T01:45:00Z',verified:'2027-01-01T05:01:00Z',
 worked_by:'张',verified_by:'李',status:'closed',annual_year:'2027',annual_number:1};
controls['#export-year'].value='2027';
ctx.equipmentExport('年度',[crossYear],ctx.pmDocument,{yearOf:r=>r.annual_year});
assert.match(preview.innerHTML,/2026-11-27/);
quarter.value='4';layout.value='quarter';layout.onchange();
assert.equal(controls['#export-year'].value,'2026');
assert.equal(preview.innerHTML.match(/11\/27/g).length,2);
assert.match(preview.innerHTML,/01\/01/);
assert.doesNotMatch(preview.innerHTML,/2026[-/]|2027[-/]|\d{2}:\d{2}/);
layout.value='orders';layout.onchange();
assert.equal(controls['#export-year'].value,'2027');
assert.match(preview.innerHTML,/2026-11-27/);

const provisional={...record,annual_number:14,provisional:true};
for(const lang of ['zh','en']){
 const label=lang==='zh'?'暂#14':'Temp. #14';
 const detailed=ctx.repairDocument([provisional],lang,'维修');
 const standard=ctx.standardOrderDocument([provisional],lang,'维修',ctx.repairSections);
 for(const html of [detailed,standard])
  assert.ok(html.includes(`<strong data-bilingual="en">${label}</strong>`));
 assert.ok(detailed.includes(`<span class="photo-reference" data-bilingual="en">${label}</span>`));
 const schedule=ctx.pmQuarterDocument([{...crossYear,worked_by:'林师傅',verified_by:'周检查员',work_note:'<确认>'}],lang,'年度','2026');
 assert.ok(schedule.includes(`<td data-bilingual="en">${lang==='en'?'1 month':'1 月'}</td>`));
 assert.ok(schedule.includes(`<td data-bilingual="zh">${lang==='en'?'Status':'状态'} · `));
 assert.ok(schedule.includes('&lt;确认&gt;'));
 assert.ok(schedule.includes('11/27<div class="schedule-signer"><span>林师傅</span></div>'));
 assert.ok(schedule.includes('01/01<div class="schedule-signer"><span>周检查员</span></div>'));
 assert.equal(schedule.match(/<col class="schedule-date">/g).length,3);
}
console.log('Bilingual order references, interval and notes preferences, date-first signatures passed');
