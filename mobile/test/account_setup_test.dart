import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:fbmn_control/account_setup.dart';
import 'package:fbmn_control/control_api.dart';

class AccountFixture implements ControlClient {
  final calls = <({String action, Json body, String? token})>[];
  bool fail = false;
  Completer<Json>? pending;
  @override Future<Json> post(String action, Json body, {String? token}) async {
    calls.add((action: action, body: Map<String, dynamic>.from(body), token: token));
    if (fail) throw const ControlFailure('account_verification_failed', 400);
    return pending?.future ?? Future.value({'ok': true});
  }
  @override void close() {}
}
void main() {
  Future<void> open(WidgetTester tester, AccountFixture api, {bool reset = false}) async {
    await tester.pumpWidget(MaterialApp(home: AccountSetupPage(
      client: api, resetPassword: reset, initialEmail: ' ADMIN@example.com ')));
    await tester.pumpAndSettle();
  }
  Future<void> send(WidgetTester tester) async {
    await tester.ensureVisible(find.text('Gửi mã xác thực'));
    await tester.tap(find.text('Gửi mã xác thực'));
    await tester.pumpAndSettle();
  }
  testWidgets('verification locks requested email and never signs in automatically', (tester) async {
    final api = AccountFixture();
    await open(tester, api); await send(tester);
    expect(api.calls.single.action, 'request-verification');
    expect(api.calls.single.body, {'email': 'admin@example.com'});
    expect(tester.widget<TextField>(find.byKey(const Key('account-email'))).enabled, false);
    await tester.enterText(find.byKey(const Key('account-otp')), '123456');
    await tester.ensureVisible(find.text('Xác nhận'));
    await tester.tap(find.text('Xác nhận')); await tester.pumpAndSettle();
    expect(api.calls.last.action, 'verify-email');
    expect(api.calls.last.body, {'email': 'admin@example.com', 'otp': '123456'});
    expect(api.calls.every((c) => c.token == null), true);
    expect(api.calls.any((c) => c.action == 'sign-in' || c.action == 'create'), false);
    expect(find.text('Về đăng nhập'), findsOneWidget);
  });
  testWidgets('password setup clears secrets and never retries an uncertain confirmation', (tester) async {
    final api = AccountFixture();
    await open(tester, api, reset: true); await send(tester);
    expect(api.calls.single.action, 'request-password-reset');
    await tester.enterText(find.byKey(const Key('account-otp')), '123456');
    await tester.enterText(find.byKey(const Key('account-password')), 'fixture-new-password');
    api.fail = true;
    await tester.ensureVisible(find.text('Xác nhận'));
    await tester.tap(find.text('Xác nhận')); await tester.pumpAndSettle();
    expect(api.calls.last.action, 'reset-password');
    expect(api.calls.length, 2);
    expect(tester.widget<TextField>(find.byKey(const Key('account-otp'))).controller!.text, '');
    expect(tester.widget<TextField>(find.byKey(const Key('account-password'))).controller!.text, '');
    expect(find.text('Về đăng nhập'), findsNothing);
    await tester.tap(find.text('Xác nhận')); await tester.pumpAndSettle();
    expect(api.calls.length, 2);
  });
  testWidgets('malformed email sends no request and busy state prevents double sends', (tester) async {
    final api = AccountFixture();
    await open(tester, api);
    await tester.enterText(find.byKey(const Key('account-email')), 'not-an-email');
    await send(tester); expect(api.calls, isEmpty);
    await tester.enterText(find.byKey(const Key('account-email')), 'admin@example.com');
    api.pending = Completer<Json>();
    await tester.tap(find.text('Gửi mã xác thực')); await tester.pump();
    expect(tester.widget<OutlinedButton>(find.byType(OutlinedButton)).onPressed, isNull);
    expect(api.calls.length, 1);
    api.pending!.complete({'ok': true}); await tester.pumpAndSettle();
  });
  testWidgets('disposing while a request is pending causes no state update error', (tester) async {
    final api = AccountFixture()..pending = Completer<Json>();
    await open(tester, api);
    await tester.tap(find.text('Gửi mã xác thực')); await tester.pump();
    await tester.pumpWidget(const MaterialApp(home: SizedBox()));
    api.pending!.complete({'ok': true}); await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
  });
}
