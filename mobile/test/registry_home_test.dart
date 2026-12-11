import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:fbmn_control/control_api.dart';
import 'package:fbmn_control/registry_home_widgets.dart';
import 'package:fbmn_control/registry_pages.dart';
import 'package:fbmn_control/ui.dart';

class HomeClient implements ControlClient {
  final requests = <Json>[];
  int total = 51;
  bool empty = false;
  Completer<Json>? pending;
  @override
  Future<Json> post(String action, Json body, {String? token}) async {
    if (action == 'sign-in') {
      return {'sessionToken': 'fixture.session',
        'actor': {'subject': 'fixture-admin', 'email': body['email']}};
    }
    if (action != 'list') {
      throw StateError('Unexpected mutation or detail call: $action');
    }
    requests.add(Map<String, dynamic>.from(body));
    if (pending != null) {
      return pending!.future;
    }
    return {'total': empty ? 0 : total, 'instances': empty ? <Json>[] : [
      {'id': 'fbmn-fixture', 'inventory': {'displayName': 'Nhà phân phối thử nghiệm'},
        'connection': 'OFFLINE', 'actualPaused': false, 'owner': null, 'heartbeat': null},
    ]};
  }
  @override
  void close() {}
}

ThemeData theme() => ThemeData(useMaterial3: true,
  colorScheme: ColorScheme.fromSeed(seedColor: purple),
  inputDecorationTheme: const InputDecorationTheme(border: OutlineInputBorder()));

Future<void> home(WidgetTester tester, HomeClient client) async {
  final session = ControlSession(client);
  await session.signIn('fixture@example.com', 'fixture');
  await tester.pumpWidget(MaterialApp(theme: theme(), home: RegistryHome(
    session: session, onInvalid: () {}, onLogout: () async {})));
  await tester.pumpAndSettle();
}

void main() {
  for (final width in [320.0, 360.0, 412.0, 720.0]) {
    testWidgets('search and filter share 70/30 row at width $width', (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = Size(width, 800);
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final controller = TextEditingController();
      addTearDown(controller.dispose);
      await tester.pumpWidget(MaterialApp(theme: theme(), home: Scaffold(body: Padding(
        padding: const EdgeInsets.all(16), child: RegistrySearchFilter(
          controller: controller, filter: 'ALL', busy: false,
          onSearch: () {}, onFilter: (_) {})))));
      final search = find.byKey(const ValueKey('registry-search-field'));
      final filter = find.byKey(const ValueKey('registry-filter-field'));
      expect(tester.getSize(search).width / tester.getSize(filter).width, closeTo(7 / 3, .01));
      expect(tester.getTopLeft(search).dy, closeTo(tester.getTopLeft(filter).dy, .01));
      expect(find.byType(FilterChip), findsNothing);
      expect(tester.takeException(), isNull);
      await tester.tap(find.byKey(const ValueKey('registry-status-filter')));
      await tester.pumpAndSettle();
      expect(find.text('Chưa ghép nối').last, findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  }

  testWidgets('large text and narrow layout stack without font suppression', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(320, 800);
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final controller = TextEditingController();
    addTearDown(controller.dispose);
    await tester.pumpWidget(MaterialApp(theme: theme(), home: MediaQuery(
      data: const MediaQueryData(textScaler: TextScaler.linear(1.6)),
      child: Scaffold(body: Padding(padding: const EdgeInsets.all(24),
        child: RegistrySearchFilter(controller: controller, filter: 'UNPAIRED',
          busy: false, onSearch: () {}, onFilter: (_) {}))))));
    final search = find.byKey(const ValueKey('registry-search-field'));
    final filter = find.byKey(const ValueKey('registry-filter-field'));
    expect(tester.getTopLeft(filter).dy, greaterThan(tester.getBottomLeft(search).dy));
    expect(tester.takeException(), isNull);
  });

  testWidgets('filter applies typed query and resets pagination, refresh retains both', (tester) async {
    final client = HomeClient();
    await home(tester, client);
    // ensureVisible alone does not account for the floating Add NPP button.
    // Use the list's bottom clearance, as a user would, before tapping.
    await tester.drag(find.byKey(const ValueKey('registry-list')), const Offset(0, -160));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('Trang sau'));
    expect(find.text('Trang sau').hitTestable(), findsOneWidget);
    await tester.tap(find.text('Trang sau').hitTestable());
    await tester.pumpAndSettle();
    expect(client.requests.last['offset'], 50);
    final search = find.byKey(const ValueKey('registry-search-field'));
    await tester.ensureVisible(search);
    await tester.enterText(search, '  mien nam  ');
    await tester.tap(find.byKey(const ValueKey('registry-status-filter')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Chưa ghép nối').last);
    await tester.pumpAndSettle();
    expect(client.requests.last, {'query': 'mien nam', 'offset': 0, 'filter': 'UNPAIRED'});
    await tester.tap(find.byTooltip('Tải lại'));
    await tester.pumpAndSettle();
    expect(client.requests.last, {'query': 'mien nam', 'offset': 0, 'filter': 'UNPAIRED'});
    expect(find.byType(FilterChip), findsNothing);
    expect(tester.takeException(), isNull);
  });

  testWidgets('empty filter can reset and no missing data is called online', (tester) async {
    final client = HomeClient()..empty = true;
    await home(tester, client);
    expect(find.text('Chưa có nhà phân phối'), findsOneWidget);
    final search = find.byKey(const ValueKey('registry-search-field'));
    await tester.enterText(search, 'khong-co');
    await tester.testTextInput.receiveAction(TextInputAction.search);
    await tester.pumpAndSettle();
    expect(find.text('Không tìm thấy NPP'), findsOneWidget);
    await tester.ensureVisible(find.text('Xóa tìm kiếm và bộ lọc'));
    await tester.tap(find.text('Xóa tìm kiếm và bộ lọc'));
    await tester.pumpAndSettle();
    expect(client.requests.last, {'query': '', 'offset': 0, 'filter': 'ALL'});
    expect(tester.widget<TextField>(search).controller!.text, '');
    expect(find.text('Đang mở'), findsNothing);
    expect(find.text('Thêm NPP'), findsOneWidget);
    await tester.tap(find.text('Thêm NPP'));
    await tester.pumpAndSettle();
    expect(find.byType(CreatePage), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('pending list disables filters and disposal ignores late replies', (tester) async {
    final client = HomeClient();
    await home(tester, client);
    client.pending = Completer<Json>();
    await tester.tap(find.byTooltip('Tải lại'));
    await tester.pump();
    expect(tester.widget<TextField>(find.byKey(const ValueKey('registry-search-field'))).enabled, false);
    expect(tester.widget<DropdownButton<String>>(find.byKey(const ValueKey('registry-status-filter'))).onChanged, isNull);
    await tester.pumpWidget(const SizedBox.shrink());
    client.pending!.complete({'instances': <Json>[], 'total': 0});
    await tester.pump();
    expect(tester.takeException(), isNull);
  });

  testWidgets('offline card does not assert current access or fabricate a route', (tester) async {
    final longName = List.filled(8, 'Tên nhà phân phối').join(' ');
    await tester.pumpWidget(MaterialApp(theme: theme(), home: Scaffold(body: SizedBox(
      width: 288, child: RegistryInstanceCard(instance: {
        'id': 'npp-fixture', 'inventory': {'displayName': longName},
        'connection': 'OFFLINE', 'actualPaused': false,
        'owner': {'email': 'owner@example.com'}, 'heartbeat': 'invalid',
      })))));
    expect(find.text('Trạng thái thực tế chưa xác nhận'), findsOneWidget);
    expect(find.text('Owner gần nhất: owner@example.com'), findsOneWidget);
    expect(find.text('Chưa nhận heartbeat'), findsOneWidget);
    expect(find.text('Đang mở'), findsNothing);
    expect(tester.takeException(), isNull);
    expect(registryHeartbeat(null), 'Chưa nhận heartbeat');
  });
}
