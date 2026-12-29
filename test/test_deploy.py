"""Only test the deployment script with an isolated, fake Docker command."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


FAKE_DOCKER = r'''#!/usr/bin/env python3
import json,os,sys
from pathlib import Path
p=Path(os.environ['FAKE_DOCKER_STATE'])
s=json.loads(p.read_text())
a=sys.argv[1:]
if a[:1]==['--config']: a=a[2:]
def save(): p.write_text(json.dumps(s))
def find(name):
    return next(((k,v) for k,v in s['containers'].items() if k==name or v['id']==name), (None,None))
def done(code=0): save(); sys.exit(code)
s['commands'].append(a)
cmd=a[0]
if cmd=='login':
    sys.stdin.read(); done()
if cmd=='pull': done(1 if os.environ.get('FAIL_PULL') else 0)
if cmd=='volume':
    volumes=s.setdefault('volumes',{})
    name=a[-1]
    if a[1]=='inspect':
        volume=volumes.get(name)
        if volume is None: done(1)
        if '--format' in a: print('true' if volume.get('managed') else '<no value>')
        done()
    if a[1]=='create':
        volumes[name]={'managed':True}
        print(name); done()
if cmd in ('inspect','container'):
    name=a[-1]; key,c=find(name)
    if c is None: done(1)
    if cmd=='inspect' and '--format' in a:
        fmt=a[a.index('--format')+1]
        value={'{{.Id}}':c['id'],'{{.Name}}':'/'+key,'{{.State.Running}}':str(c['running']).lower(),
               '{{.HostConfig.RestartPolicy.Name}}':c['restart'],'{{.RestartCount}}':c.get('restarts',0)}.get(fmt,'true' if c.get('managed',True) else '<no value>')
        print(value)
    done()
if cmd=='run':
    if '--rm' in a:
        if '-e' in a and os.environ.get('FAIL_DATA_CHECK'): done(1)
        done(1 if os.environ.get('FAIL_PREFLIGHT') else 0)
    if os.environ.get('FAIL_RUN'): done(1)
    name=a[a.index('--name')+1]
    if name in s['containers']: done(1)
    s['created']=s.get('created',0)+1
    cid='new-id' if s['created']==1 else 'new-id-'+str(s['created'])
    mounts=[a[i+1] for i,value in enumerate(a) if value=='--mount']
    s['containers'][name]={'id':cid,'running':True,'restart':'unless-stopped','managed':True,'mounts':mounts}
    done()
if cmd=='exec': done(1 if os.environ.get('FAIL_READY') else 0)
if cmd=='update':
    _,c=find(a[-1]); c['restart']=next(x.split('=',1)[1] for x in a if x.startswith('--restart=')); done()
if cmd=='stop':
    if os.environ.get('FAIL_STOP') and not s.get('stop_failed'):
        s['stop_failed']=True; done(1)
    _,c=find(a[-1]); c['running']=False; done()
if cmd=='start':
    _,c=find(a[-1]); c['running']=True; done()
if cmd=='rm':
    key,_=find(a[-1]); s['containers'].pop(key,None); done()
if cmd=='rename':
    if os.environ.get('FAIL_RENAME') and not s.get('rename_failed'):
        s['rename_failed']=True; done(1)
    key,c=find(a[1]); s['containers'].pop(key); s['containers'][a[2]]=c; done()
raise SystemExit('Unexpected fake Docker invocation: '+repr(a))
'''


@unittest.skipUnless(shutil.which('bash') and shutil.which('flock'), 'Linux bash/flock required')
class DeployTests(unittest.TestCase):
    def run_deploy(self, existing=True, initial=None, initial_volumes=None, deployments=1, **flags):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            (root/'settings.json').write_text('{}')
            state=root/'state.json'
            containers={}
            if existing:
                containers['aternos-afk-bot']={'id':'old-id','running':True,'restart':'unless-stopped','managed':True}
            if initial is not None:
                containers=initial
            state.write_text(json.dumps({'containers':containers,'commands':[],'volumes':initial_volumes or {}}))
            binary=root/'bin'
            binary.mkdir()
            docker=binary/'docker'
            docker.write_text(FAKE_DOCKER)
            docker.chmod(0o755)
            # Avoid waiting five minutes to exercise rollback on repeated crashes.
            if flags.get('FAIL_READY'):
                initial=json.loads(state.read_text())
                initial['force_restarts']=2
                state.write_text(json.dumps(initial))
                docker.write_text(FAKE_DOCKER.replace("c.get('restarts',0)", "s.get('force_restarts',0)"))
            env={**os.environ,'PATH':str(binary)+os.pathsep+os.environ['PATH'],
                 'BOT_DEPLOY_DIR':str(root),'FAKE_DOCKER_STATE':str(state),**flags}
            for _ in range(deployments):
                result=subprocess.run(['bash',str(Path(__file__).resolve().parents[1]/'scripts/deploy.sh'),
                    'ghcr.io/example/bot@sha256:'+'a'*64,'example'],input='temporary-token',
                    text=True,capture_output=True,env=env,timeout=20)
                if result.returncode: break
            return result,json.loads(state.read_text()),(root/'current-image').exists()

    def assert_old_running(self,state):
        old=state['containers']['aternos-afk-bot']
        self.assertEqual(old['id'],'old-id')
        self.assertTrue(old['running'])
        self.assertEqual(old['restart'],'unless-stopped')

    def test_success_stops_old_before_starting_new_and_keeps_backup(self):
        result,state,committed=self.run_deploy()
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertTrue(committed)
        self.assertEqual(state['containers']['aternos-afk-bot']['id'],'new-id')
        old=state['containers']['aternos-afk-bot-previous']
        self.assertFalse(old['running'])
        self.assertEqual(old['restart'],'no')
        commands=state['commands']
        stop=next(i for i,a in enumerate(commands) if a[0]=='stop')
        start=next(i for i,a in enumerate(commands) if a[0]=='run' and '-d' in a)
        self.assertLess(stop,start)

    def test_first_deployment(self):
        result,state,committed=self.run_deploy(existing=False)
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertTrue(committed)
        self.assertTrue(state['containers']['aternos-afk-bot']['running'])

    def test_pull_or_preflight_failure_keeps_old_running(self):
        for flag in ('FAIL_PULL','FAIL_PREFLIGHT'):
            with self.subTest(flag=flag):
                result,state,committed=self.run_deploy(**{flag:'1'})
                self.assertNotEqual(result.returncode,0)
                self.assertFalse(committed)
                self.assert_old_running(state)
                self.assertFalse(any(a[0]=='stop' for a in state['commands']))

    def test_failure_during_switch_also_restores_old(self):
        for flag in ('FAIL_STOP','FAIL_RENAME','FAIL_RUN','FAIL_READY'):
            with self.subTest(flag=flag):
                result,state,committed=self.run_deploy(**{flag:'1'})
                self.assertNotEqual(result.returncode,0)
                self.assertFalse(committed)
                self.assert_old_running(state)

    def test_first_deployment_failure_retains_stopped_container_for_diagnosis(self):
        result,state,committed=self.run_deploy(existing=False,FAIL_READY='1')
        self.assertNotEqual(result.returncode,0)
        self.assertFalse(committed)
        failed=state['containers']['aternos-afk-bot']
        self.assertFalse(failed['running'])
        self.assertEqual(failed['restart'],'no')

    def test_unmanaged_container_is_never_stopped_or_replaced(self):
        initial={'aternos-afk-bot':{'id':'other-id','running':True,'restart':'always','managed':False}}
        result,state,_=self.run_deploy(initial=initial)
        self.assertNotEqual(result.returncode,0)
        self.assertTrue(state['containers']['aternos-afk-bot']['running'])
        self.assertFalse(any(a[0] in ('stop','update','rm','rename') for a in state['commands']))

    def test_rollback_preserves_a_previously_stopped_bot(self):
        initial={'aternos-afk-bot':{'id':'old-id','running':False,'restart':'no','managed':True}}
        result,state,_=self.run_deploy(initial=initial,FAIL_RUN='1')
        self.assertNotEqual(result.returncode,0)
        self.assertEqual(state['containers']['aternos-afk-bot']['id'],'old-id')
        self.assertFalse(state['containers']['aternos-afk-bot']['running'])
        self.assertEqual(state['containers']['aternos-afk-bot']['restart'],'no')

    def test_same_data_volume_is_reused_after_replacing_a_container(self):
        result,state,committed=self.run_deploy(deployments=2)
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertTrue(committed)
        self.assertEqual(len(state['volumes']),1)
        creates=[a for a in state['commands'] if a[:2]==['volume','create']]
        self.assertEqual(len(creates),1)
        mount='type=volume,source=aternos-afk-bot-data,target=/app/data'
        for name in ['aternos-afk-bot','aternos-afk-bot-previous']:
            self.assertIn(mount,state['containers'][name]['mounts'])
        self.assertFalse(any(a[:2]==['volume','rm'] for a in state['commands']))

    def test_unwritable_data_volume_keeps_existing_bot_running(self):
        result,state,committed=self.run_deploy(FAIL_DATA_CHECK='1')
        self.assertNotEqual(result.returncode,0)
        self.assertFalse(committed)
        self.assert_old_running(state)
        self.assertFalse(any(a[0]=='stop' for a in state['commands']))

    def test_unmanaged_data_volume_is_never_adopted(self):
        initial={'aternos-afk-bot-data':{'managed':False}}
        result,state,_=self.run_deploy(initial_volumes=initial)
        self.assertNotEqual(result.returncode,0)
        self.assertEqual(state['volumes'],initial)
        self.assert_old_running(state)
        self.assertFalse(any(a[0]=='stop' for a in state['commands']))

if __name__=='__main__':
    unittest.main()
