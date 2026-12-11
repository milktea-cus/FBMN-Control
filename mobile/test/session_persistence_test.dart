import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:fbmn_control/control_api.dart';
import 'package:fbmn_control/main.dart';

const origin='https://control.example.com';
class Store implements ControlSessionStore {
  Json? value;
  int clears=0;
  bool failClear=false;
  @override Future<Json?> read()async=>value==null?null:Map<String,dynamic>.of(value!);
  @override Future<void> write(Json record)async{value=Map<String,dynamic>.of(record);}
  @override Future<void> clear()async{if(failClear)throw StateError('storage unavailable');value=null;clears++;}
}
class Api implements ControlClient {
  final calls=<String>[];
  final tokens=<String?>[];
  ControlFailure? failure;
  @override Future<Json> post(String action,Json body,{String? token})async{
    calls.add(action);tokens.add(token);
    if(action=='sign-in')return {'sessionToken':'fixture.signed','actor':{'subject':'admin-fixture','email':body['email']}};
    if(failure!=null)throw failure!;
    if(action=='list')return {'instances':<Json>[],'total':0};
    return {'ok':true};
  }
  @override void close(){}
}
ControlSession scoped(Api api,Store store)=>ControlSession(api,store:store,origin:origin);
void main(){
  test('saved encrypted-store contract survives disposal and restores without password or fresh write grant',()async{
    final store=Store(),api=Api();
    // A separate app process uses the same store, never the old memory.
    final login=scoped(api,store);
    await login.signIn('admin@example.com','password-fixture');
    expect(store.value!.keys.toSet(),{'origin','token','subject','email'});
    expect(store.value!.values, isNot(contains('password-fixture')));
    login.clear();
    final next=scoped(api,store);
    await next.restore();
    expect(next.authenticated,true);
    expect(next.email,'admin@example.com');
    expect(next.fresh,false);
    expect(api.calls,['sign-in','list']);
    expect(store.clears,0);
  });
  test('network failure preserves saved session and confirmed rejection clears it',()async{
    final store=Store(),api=Api();
    await scoped(api,store).signIn('admin@example.com','fixture');
    final restored=scoped(api,store);
    api.failure=const ControlFailure('auth_unavailable',503);
    await expectLater(restored.restore(),throwsA(isA<ControlFailure>()));
    expect(store.value,isNotNull);
    expect(restored.authenticated,false);
    api.failure=null;
    await restored.restore();
    expect(restored.authenticated,true);
    api.failure=const ControlFailure('unauthorized',401);
    await expectLater(restored.call('list',{}),throwsA(isA<ControlFailure>()));
    expect(store.value,isNull);
    expect(restored.authenticated,false);
  });
  test('explicit logout after a transient restore failure revokes the saved token',()async{
    final store=Store(),api=Api();
    await scoped(api,store).signIn('admin@example.com','fixture');
    final restored=scoped(api,store);
    api.failure=const ControlFailure('auth_unavailable',503);
    await expectLater(restored.restore(),throwsA(isA<ControlFailure>()));
    expect(restored.authenticated,false);
    expect(store.value,isNotNull);
    api.failure=null;
    await restored.signOut();
    expect(api.calls.last,'sign-out');
    expect(api.tokens.last,'fixture.signed');
    expect(store.value,isNull);
    expect(restored.authenticated,false);
  });
  test('logout removes the durable credential even when remote revocation fails',()async{
    final store=Store(),api=Api();
    final current=scoped(api,store);
    await current.signIn('admin@example.com','fixture');
    api.failure=const ControlFailure('unavailable');
    await expectLater(current.signOut(),throwsA(isA<ControlFailure>()));
    expect(store.value,isNull);
    expect(current.authenticated,false);
    final restarted=scoped(api,store);
    await restarted.restore();
    expect(restarted.authenticated,false);
  });
  test('failed secure deletion blocks restore and still attempts revocation',()async{
    final store=Store(),api=Api();
    final current=scoped(api,store);
    await current.signIn('admin@example.com','fixture');
    store.failClear=true;
    await expectLater(current.signOut(),throwsA(isA<ControlFailure>()));
    expect(current.storageClearRequired,true);
    expect(current.authenticated,false);
    expect(api.calls.last,'sign-out');
    await expectLater(current.restore(),throwsA(isA<ControlFailure>()));
    expect(current.authenticated,false);
    store.failClear=false;
    await current.restore();
    expect(store.value,isNull);
    expect(current.storageClearRequired,false);
  });
  testWidgets('background time and process recreation do not log out',(tester)async{
    final store=Store(),api=Api();
    await scoped(api,store).signIn('admin@example.com','fixture');
    await tester.pumpWidget(ControlApp(client:api,store:store,origin:origin));
    await tester.pumpAndSettle();
    expect(find.text('Nhà phân phối'),findsWidgets);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    await tester.pump(const Duration(minutes:6));
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pumpAndSettle();
    expect(find.text('Đăng nhập'),findsNothing);
    expect(api.calls.where((x)=>x=='sign-out'),isEmpty);
    await tester.pumpWidget(const SizedBox.shrink());
    final restarted=Api();
    await tester.pumpWidget(ControlApp(client:restarted,store:store,origin:origin));
    await tester.pumpAndSettle();
    expect(find.text('Đăng nhập'),findsNothing);
    expect(restarted.calls,contains('list'));
    expect(store.clears,0);
  });
}
