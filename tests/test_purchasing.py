import base64
import tempfile
import unittest
from contextlib import closing
from datetime import date
from pathlib import Path
from unittest.mock import patch
from harvest import core, monthly, purchasing


class PurchaseWorkflow(unittest.TestCase):
    def test_permissions_approval_receipt_and_export(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict('os.environ', {}, clear=True):
            path = Path(tmp)/'qa.sqlite'
            core.initialize(path)
            with closing(core.connect(path)) as db:
                for role, name in [('manager','经理'),('employee','采购主管'),('employee','申请人'),('employee','其他员工')]:
                    db.execute("INSERT INTO users(role,username,name,rate,password) VALUES(?,?,?,0,'unused')",(role,name,name))
                boss, lead, worker, other = db.execute('SELECT * FROM users ORDER BY id').fetchall()
                def act(user,action,**values):
                    with db:
                        return core.mutate(db,user,'purchase_'+action,values)
                db.commit()
                for u,level in [(lead,'manage'),(worker,'apply'),(other,'apply')]:
                    act(boss,'access',user_id=u['id'],level=level)
                req=dict(item='扫帚',requested=3,specs='长柄',due='2030-11-01')
                oid=act(worker,'create',**req)['id']
                self.assertFalse(purchasing.listing(db,other)['orders'])
                with self.assertRaises(core.RuleError): act(worker,'approve',id=oid,category='清洁工具')
                act(lead,'approve',id=oid,category='清洁工具')
                payload=dict(id=oid,bought=2,amount='15.25',buyer='王师傅',file='')
                with self.assertRaises(core.RuleError): act(lead,'close',**payload)
                blob=b'%PDF-1.4\nreceipt'
                payload['file']=base64.b64encode(blob).decode()
                payload.pop('buyer')
                payload['buyer_id'] = worker['id']
                with self.assertRaises(core.RuleError):
                    act(lead,'close',**dict(payload,buyer_id=9999))
                act(lead,'close',**payload)
                with self.assertRaises(core.RuleError): act(lead,'close',**payload)
                key=db.execute('SELECT receipt FROM purchases WHERE id=?',(oid,)).fetchone()[0]
                self.assertEqual(purchasing.receipt_store(path,key),blob)
                declined=act(worker,'create',**req)['id']
                act(lead,'decline',id=declined,reason='有库存')
                report=monthly.build(db,boss,date.today().strftime('%Y-%m'),'purchases')
                items=[dict(zip(report['columns'],r)) for r in report['rows']]
                self.assertEqual((items[0]['申请数量'],items[0]['实购数量'],items[0]['实际金额']),(3,2,'15.25'))
                self.assertEqual(items[0]['实际采购人'],worker['name'])
                self.assertEqual(items[1]['驳回原因'],'有库存')
                act(boss,'access',user_id=lead['id'],level='none')
                with self.assertRaises(core.RuleError): purchasing.listing(db,lead)
