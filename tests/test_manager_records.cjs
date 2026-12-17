const assert = require('node:assert/strict');
const vm = require('node:vm');
const source = require('node:fs').readFileSync('harvest/web/app.js','utf8');
const elements = {};
const field = key => elements[key] ??= {value:'',isConnected:true,focus(){}};
const kinds = ['employees','products','purchases'].map(kind=>({dataset:{kind}}));
const requests = [];
const ctx = {
    document:{querySelector:field,querySelectorAll:()=>kinds},
    page:'exports', content(html){ field('main').innerHTML = html },
    async api(path) {
        requests.push(path);
        if(path.startsWith('monthly?')) return {title:'统计',columns:[],rows:[]};
        return {products:['平菇','香菇'].map(product=>({product,lots:[{number:'AB12'},{number:'CD34'}]}))};
    }
};
vm.createContext(ctx);
function run(start,end) {
    const i=source.indexOf(start), j=source.indexOf(end,i);
    assert.ok(i>=0 && j>i);
    vm.runInContext(source.slice(i,j),ctx);
}
run('const localDate =','function storageSize');
run('function navIcon','function tabPosition');
run('function countPermission','async function audit(');
run('let exportMode=', 'function chineseValidation');
run('let batchRequest =','// Date controls');
assert.equal(ctx.auditWeek('2026-01-04').start,'2025-12-28');
assert.equal(ctx.auditWeek('2024-03-07').start,'2024-02-29');
assert.equal(ctx.auditWeek('2026-03-12').start,'2026-03-05');
assert.equal(ctx.auditWeek().end,vm.runInContext('localDate()',ctx));

const lots = {
    lot_number:'DEMO3A',
    products:[{product:'3lb 香菇·封膜',quantity:70,unit:'盒'},{product:'白玉菇',quantity:5,unit:'箱'}],
    rows:['2026-11-22','2026-11-21'].map((date,i)=>({
        date,employee:'王明',username:'employee2',report_id:9-i,
        product:'3lb 香菇·封膜',quantity:i?20:50,unit:'盒'
    }))
};
lots.rows.push({...lots.rows[0],product:'白玉菇',quantity:5,unit:'箱'});
const detail=ctx.batchDetail(lots);
assert.match(detail,/2026-11-21 至 2026-11-22/);
assert.match(detail,/70 <small>盒/);
assert.match(detail,/5 <small>箱/);
assert.match(detail,/3 条记录 · 1 名员工/);
assert.match(detail,/data-back.*返回列表[\s\S]*batch-download/);
assert.doesNotMatch(ctx.batchDetail({...lots,rows:[]}),/batch-download/);

const staff = [
    {id:1,role:'manager',name:'经理',username:'boss',rate:2500,purchase_level:'manage'},
    {id:2,role:'employee',name:'李<华>',username:'WorkerA',rate:1760,can_count:1},
    {id:3,role:'employee',name:'已删除',username:'former',deleted:true}
];
ctx.state={user:staff[0],users:staff};
const roleButtons=['all','employee','manager'].map(roleFilter=>({dataset:{roleFilter},setAttribute(){}}));
ctx.document.querySelectorAll=selector=>selector==='[data-role-filter]'?roleButtons:kinds;
ctx.users();
const staffRows=field('#staff-rows'), staffQuery=field('#staff-query');
assert.doesNotMatch(staffRows.innerHTML,/已删除|data-delete-user="1"/);
assert.match(staffRows.innerHTML,/李&lt;华&gt;/);
staffQuery.value='workera';
staffQuery.oninput();
assert.doesNotMatch(staffRows.innerHTML,/boss/);
assert.match(staffRows.innerHTML,/17.60/);
roleButtons[2].onclick();
assert.equal(field('#staff-empty').hidden,false);
roleButtons[1].onclick();
assert.match(staffRows.innerHTML,/data-delete-user="2"/);
let edited,deleted;
Object.assign(ctx,{
    formModal:(title,fields,action,extra)=>{edited=extra.id},
    field:()=>'',repairAccessInputs:()=>'',deleteUser:id=>{deleted=id}
});
const clickStaff=dataset=>staffRows.onclick({target:{closest:()=>({dataset})}});
clickStaff({user:'2'});
clickStaff({deleteUser:'2'});
assert.equal(edited,2);
assert.equal(deleted,2);

const events = ['04:05','04:00','03:59'].map(time=>({
    at:'2026-07-01T'+time+':00Z',view:{actor:'张',title:'修改',subject:'<名称>'}
}));
const timeline=ctx.auditTimeline(events);
assert.equal(timeline.match(/<h3>/g).length,2);
assert.match(timeline,/00:05:00/);
assert.match(timeline,/23:59:00/);
assert.match(timeline,/&lt;名称&gt;/);
(async()=>{
    const filters=field('#batch-filters');
    filters.elements={scope:{value:'active'}};
    filters.querySelector=field;
    ctx.batchSearch();
    await new Promise(resolve=>setImmediate(resolve));
    const search=field('#catalog-query'), results=field('#batch-results');
    assert.match(results.innerHTML,/2 项产品 · 2 个批号/);
    search.value='ab1';
    search.oninput();
    assert.match(results.innerHTML,/2 项产品 · 1 个批号/);
    assert.doesNotMatch(results.innerHTML,/CD34/);
    search.value='香菇';
    search.oninput();
    assert.doesNotMatch(results.innerHTML,/平菇/);
    assert.match(results.innerHTML,/1 项产品 · 2 个批号/);
    assert.equal(requests.length,1);
    const help=field('.report-help'), info=field('#report-info'), guide=field('#report-guide');
    info.setAttribute=(key,value)=>{info[key]=value};
    guide.hidden=true;
    ctx.bindReportHelp({note:'<说明>'},'employees');
    assert.match(guide.innerHTML,/&lt;说明&gt;/);
    help.onpointerenter({pointerType:'touch'});
    assert.equal(guide.hidden,true);
    help.onpointerenter({pointerType:'mouse'});
    assert.equal(guide.hidden,false);
    help.onpointerleave();
    assert.equal(guide.hidden,true);
    info.onclick();
    help.onpointerleave();
    assert.equal(info['aria-expanded'],'true');
    help.onkeydown({key:'Escape'});
    assert.equal(guide.hidden,true);
    assert.equal(info['aria-expanded'],'false');
    await ctx.monthlyExports();
    assert.match(guide.innerHTML,/计件金额/);
    assert.doesNotMatch(field('#export-preview').innerHTML,/计件金额|统计口径/);
    for (const button of kinds) {
        button.onclick();
        assert.ok(requests.at(-1).endsWith('&kind='+button.dataset.kind));
        assert.ok(field('main').innerHTML.includes(`data-kind="${button.dataset.kind}" aria-pressed="true"`));
    }
    console.log('Manager records passed');
})().catch(error=>{console.error(error);process.exitCode=1});
