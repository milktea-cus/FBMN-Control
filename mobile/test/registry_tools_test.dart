import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:fbmn_control/control_api.dart';
import 'package:fbmn_control/registry_tools.dart';

class ExportFixture implements ControlClient {
  final calls=<String>[];
  bool unsafeBundle=false;
  @override Future<Json> post(String action,Json body,{String? token})async{
    calls.add(action);
    if(action=='sign-in')return {'sessionToken':'fixture.private-session','actor':{'subject':'operator','email':body['email']}};
    if(action=='export') {
      return {'snapshot':{'schemaVersion':1,'kind':'fbmn-registry-metadata',
        'exportedAt':'2026-12-09T00:00:00.000Z','count':1,'entries':[{'instanceId':'npp-a'}]},'sha256':'a'*64};
    }
    if(action=='onboarding') {
      return {'schemaVersion':1,'instanceId':'npp-a','productionEnabled':false,'files':{
        'config/instance.json':{'schemaVersion':1,'instanceId':'npp-a','productionEnabled':unsafeBundle,'connector':{'enabled':false}},
        'backend/instance.public.json':{'schemaVersion':1,'instanceId':'npp-a','controlOrigin':'https://control.example.com','inventory':{}},
      }};
    }
    throw const ControlFailure('invalid_request');
  }
  @override void close(){}
}
void main(){
  testWidgets('Explicit JSON sharing sends only exported metadata, never the session',(tester)async{
    final api=ExportFixture(),session=ControlSession(api);
    await session.signIn('operator@example.com','fixture-password');
    MethodCall? shared;
    const channel=MethodChannel('vn.fbmn.control/export');
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(channel,(call)async{shared=call;return null;});
    addTearDown(()=>tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(channel,null));
    await tester.pumpWidget(MaterialApp(home:RegistryToolsPage(session:session,onInvalid:(){},instanceId:'npp-a')));
    await tester.tap(find.text('Tạo bản xuất metadata'));await tester.pumpAndSettle();
    expect(api.calls,['sign-in','export']);
    await tester.ensureVisible(find.text('Lưu / chia sẻ file JSON'));
    await tester.tap(find.text('Lưu / chia sẻ file JSON'));
    // The busy indicator intentionally keeps animating until the user confirms.
    // Pump the dialog transition, not pumpAndSettle on that indeterminate spinner.
    await tester.pump();await tester.pump(const Duration(milliseconds:300));
    expect(find.byType(AlertDialog),findsOneWidget);
    expect(find.byType(LinearProgressIndicator),findsOneWidget);
    expect(shared,isNull);
    await tester.tap(find.text('Xác nhận'));await tester.pumpAndSettle();
    expect(find.byType(AlertDialog),findsNothing);
    expect(find.byType(LinearProgressIndicator),findsNothing);
    expect(shared?.method,'share');
    final args=Map<String,dynamic>.from(shared!.arguments as Map);
    expect(args['kind'],'registry');
    expect(args['json'],isNot(contains('fixture.private-session')));
    expect((jsonDecode(args['json'] as String) as Map)['snapshot']['count'],1);
  });
  testWidgets('Onboarding response cannot silently enable production',(tester)async{
    final api=ExportFixture()..unsafeBundle=true,session=ControlSession(api);
    await session.signIn('operator@example.com','fixture-password');
    await tester.pumpWidget(MaterialApp(home:RegistryToolsPage(session:session,onInvalid:(){},instanceId:'npp-a')));
    await tester.tap(find.text('Sinh cấu hình từ hồ sơ NPP'));await tester.pumpAndSettle();
    expect(find.text('Phản hồi không hợp lệ.'),findsOneWidget);
    expect(find.text('Lưu / chia sẻ file'),findsNothing);
    expect(api.calls,['sign-in','onboarding']);
  });
  testWidgets('Global export does not offer an unscoped onboarding action',(tester)async{
    final session=ControlSession(ExportFixture());
    await tester.pumpWidget(MaterialApp(home:RegistryToolsPage(session:session,onInvalid:(){})));
    expect(find.text('Sinh cấu hình từ hồ sơ NPP'),findsNothing);
    expect(find.text('Tạo bản xuất metadata'),findsOneWidget);
  });
}
