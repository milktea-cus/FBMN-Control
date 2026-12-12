import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:fbmn_control/control_api.dart';
import 'package:fbmn_control/registry_pages.dart';

Json fixture()=>{'instanceId':'npp-a','verificationRef':'provider-123','logoKey':'branding/logo.webp','contact':null,
  'inventory':{'displayName':'NPP A','repoFullName':'fixture/npp-a','repoId':123,'repoOwnerId':100,'repoOwnerType':'User','releaseActorId':100,
    'releaseIssue':2,'apiOrigin':'https://api.example.com','prismaWorkspaceId':'workspace','prismaProjectId':'project','prismaServiceId':'service',
    'tursoUrl':'libsql://npp-a.turso.io','databaseProjectId':'default','databaseId':'db-a','cloudflareAccountId':'a'*32,
    'pagesProject':'npp-a','pagesOrigin':'https://npp-a.pages.dev','imageWorker':'img-a','imageBucket':'img-a','imageOrigin':'https://image.example.com',
    'releaseWorker':'release-a','releaseBucket':'release-a','releaseOrigin':'https://release.example.com','neonProjectId':'neon-a',
    'neonAuthUrl':'https://ep-npp-a.neonauth.us-east-1.aws.neon.tech/neondb/auth','firebaseAdminProjectId':'firebase-a',
    'firebaseAdminAppId':'1:123:android:abcdef','adminApplicationId':'vn.fbmn.nppa','adminSignerSha256':'b'*64}};

class RegistrationClient implements ControlClient{
  final calls=<String>[];
  @override Future<Json> post(String action,Json body,{String? token})async{
    calls.add(action);throw const ControlFailure('invalid_request');
  }
  @override void close(){}
}
void main(){
  test('imports only expected typed public fields',(){
    final data=fixture();
    final fields=parseRegistrationFields(jsonEncode(data));
    expect(fields.length,requiredInventory.length+4);
    expect(fields['instanceId'],'npp-a');expect(fields['repoId'],'123');expect(fields['contact'],'');
    final inv=data['inventory'] as Json;
    for(final key in ['TURSO_AUTH_TOKEN','enrollmentSecret','privateKey']){
      expect(()=>parseRegistrationFields(jsonEncode({...data,'inventory':{...inv,key:'secret'}})),throwsFormatException);
    }
    expect(()=>parseRegistrationFields(jsonEncode({...data,'token':'secret'})),throwsFormatException);
    expect(()=>parseRegistrationFields(jsonEncode({...data,'inventory':{...inv,'repoId':'123'}})),throwsFormatException);
    expect(()=>parseRegistrationFields(jsonEncode({...data,'inventory':{...inv,'apiOrigin':'https://user:secret@api.example.com'}})),throwsFormatException);
    expect(()=>parseRegistrationFields(jsonEncode({...data,'inventory':{...inv,'tursoUrl':'libsql://npp-a.turso.io?authToken=x'}})),throwsFormatException);
    expect(()=>parseRegistrationFields('x'*32769),throwsFormatException);
    expect(parseRegistrationFields(jsonEncode({...data,'inventory':{...inv,'displayName':'a'*80}}))['displayName'],'a'*80);
    expect(parseRegistrationFields(jsonEncode({...data,'inventory':{...inv,'repoOwnerType':'Organization','repoOwnerId':101}}))['repoOwnerType'],'Organization');
    for(final k in ['prismaWorkspaceId','prismaProjectId','prismaServiceId','pagesProject','imageWorker','imageBucket',
      'releaseWorker','releaseBucket','neonProjectId','firebaseAdminProjectId','databaseProjectId','databaseId']){
      for(final bad in ['with spaces','-bad','a'*129]){
        expect(()=>parseRegistrationFields(jsonEncode({...data,'inventory':{...inv,k:bad}})),throwsFormatException);
      }
    }
    for(final patch in <Json>[
      {'displayName':'a'*81},
      {'repoFullName':'invalid repository'},
      {'repoFullName':'a/b/c'},
      {'adminApplicationId':'invalid-package'},
      {'adminApplicationId':'vn.fbmn.order'},
      {'adminApplicationId':'vn.fbmn.control'},
      {'firebaseAdminAppId':'1:123:ios:abcdef'},
      {'firebaseAdminAppId':'1:abc:android:abcdef'},
      {'repoOwnerId':101},
      {'repoOwnerType':'Organization'},
      {'databaseId':'tando-old'},
      {'apiOrigin':'https://ik5uf7pptx22qo81b0vzfr2e.example.com'},
      {'pagesOrigin':inv['apiOrigin']},
      {'imageOrigin':inv['releaseOrigin']},
      {'apiOrigin':Uri.parse(inv['neonAuthUrl'] as String).origin},
      {'releaseBucket':inv['imageBucket']},
      {'releaseWorker':inv['imageWorker']},
    ]){
      expect(()=>parseRegistrationFields(jsonEncode({...data,'inventory':{...inv,...patch}})),throwsFormatException);
    }
  });
  testWidgets('explicit paste only fills form and never authorizes create',(tester)async{
    final client=RegistrationClient(),session=ControlSession(client);
    var reads=0;
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform,(call)async{
      if(call.method=='Clipboard.getData'){reads++;return {'text':jsonEncode(fixture())};}
      return null;
    });
    addTearDown(()=>tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform,null));
    await tester.pumpWidget(MaterialApp(home:CreatePage(session:session,onInvalid:(){})));
    expect(reads,0);
    await tester.tap(find.byKey(const ValueKey('import-registration')));
    await tester.pumpAndSettle();
    expect(reads,1);expect(find.text('npp-a'),findsWidgets);
    expect(find.text('NPP A'),findsWidgets);
    expect(client.calls,isEmpty);
    await tester.scrollUntilVisible(find.byType(CheckboxListTile),500,scrollable:find.byType(Scrollable).first);
    expect(tester.widget<CheckboxListTile>(find.byType(CheckboxListTile)).value,false);
    await tester.scrollUntilVisible(find.widgetWithText(FilledButton,'Tạo hồ sơ PENDING'),200,scrollable:find.byType(Scrollable).first);
    expect(tester.widget<FilledButton>(find.widgetWithText(FilledButton,'Tạo hồ sơ PENDING')).onPressed,isNull);
    expect(client.calls,isEmpty);
  });
}
