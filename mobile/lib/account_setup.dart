import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'control_api.dart';

/// Completes a pre-provisioned account. Never creates an account or a session.
class AccountSetupPage extends StatefulWidget {
  const AccountSetupPage({super.key, required this.client,
    required this.resetPassword, this.initialEmail = ''});
  final ControlClient client;
  final bool resetPassword;
  final String initialEmail;
  @override State<AccountSetupPage> createState() => _AccountSetupPageState();
}

class _AccountSetupPageState extends State<AccountSetupPage>
    with WidgetsBindingObserver {
  late final address = TextEditingController(text: widget.initialEmail.trim().toLowerCase());
  final otp = TextEditingController(), password = TextEditingController();
  String? requestedEmail, error;
  bool busy = false, done = false;

  @override void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }
  @override void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused || state == AppLifecycleState.hidden) {
      otp.clear(); password.clear();
    }
  }
  String message(Object error) => error is ControlFailure
      ? error.message : const ControlFailure('unavailable').message;

  Future<void> send() async {
    if (busy || done) return;
    final email = requestedEmail ?? address.text.trim().toLowerCase();
    if (email.length > 254 || !RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$').hasMatch(email)) {
      setState(() => error = 'Nhập email tài khoản đã được cấp.'); return;
    }
    otp.clear(); password.clear();
    setState(() { busy = true; error = null; });
    try {
      final response = await widget.client.post(widget.resetPassword
          ? 'request-password-reset' : 'request-verification', {'email': email});
      if (response['ok'] != true) throw const ControlFailure('invalid_response');
      if (mounted) setState(() { requestedEmail = email; address.text = email; });
    } catch (e) {
      if (mounted) setState(() => error = message(e));
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> confirm() async {
    final email = requestedEmail;
    if (busy || done || email == null) return;
    if (!RegExp(r'^\d{6}$').hasMatch(otp.text) ||
        (widget.resetPassword && (password.text.length < 8 || password.text.length > 128))) {
      setState(() => error = widget.resetPassword
          ? 'Nhập mã 6 số và mật khẩu từ 8 đến 128 ký tự.' : 'Nhập mã xác thực gồm 6 số.');
      return;
    }
    final body = <String, dynamic>{'email': email, 'otp': otp.text,
      if (widget.resetPassword) 'password': password.text};
    otp.clear(); password.clear();
    setState(() { busy = true; error = null; });
    try {
      final response = await widget.client.post(widget.resetPassword
          ? 'reset-password' : 'verify-email', body);
      if (response['ok'] != true) throw const ControlFailure('invalid_response');
      if (mounted) setState(() => done = true);
    } catch (e) {
      if (mounted) setState(() => error = message(e));
    } finally {
      body.clear();
      if (mounted) setState(() => busy = false);
    }
  }

  @override void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    address.dispose(); otp.dispose(); password.dispose();
    super.dispose();
  }
  @override Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: Text(widget.resetPassword ? 'Đặt / quên mật khẩu' : 'Xác minh email')),
    body: SafeArea(child: Center(child: SingleChildScrollView(
      padding: const EdgeInsets.all(24),
      child: ConstrainedBox(constraints: const BoxConstraints(maxWidth: 440),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          const Text('Chỉ dùng cho tài khoản đã được cấp quyền. Không đăng ký tài khoản mới.'),
          const SizedBox(height: 20),
          if (done) ...[
            Text(widget.resetPassword
                ? 'Đã đặt mật khẩu. Hãy quay lại đăng nhập; email vẫn phải được xác minh.'
                : 'Đã xác minh email. Hãy đặt mật khẩu nếu chưa có, rồi đăng nhập.'),
            const SizedBox(height: 16),
            FilledButton(onPressed: () => Navigator.of(context).pop(), child: const Text('Về đăng nhập')),
          ] else ...[
            TextField(key: const Key('account-email'), controller: address,
              enabled: !busy && requestedEmail == null,
              keyboardType: TextInputType.emailAddress, autocorrect: false,
              decoration: const InputDecoration(labelText: 'Email đã được cấp')),
            const SizedBox(height: 12),
            OutlinedButton(onPressed: busy ? null : send,
              child: Text(requestedEmail == null ? 'Gửi mã xác thực' : 'Gửi lại mã')),
            if (requestedEmail != null) ...[
              const SizedBox(height: 16),
              const Text('Nhập mã nhận trong email tại đây. Không chia sẻ mã OTP hoặc mật khẩu trong chat.'),
              const SizedBox(height: 12),
              TextField(key: const Key('account-otp'), controller: otp, enabled: !busy,
                keyboardType: TextInputType.number, autocorrect: false, enableSuggestions: false,
                inputFormatters: [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(6)],
                decoration: const InputDecoration(labelText: 'Mã xác thực 6 số')),
              if (widget.resetPassword) ...[
                const SizedBox(height: 12),
                TextField(key: const Key('account-password'), controller: password,
                  enabled: !busy, obscureText: true, autocorrect: false, enableSuggestions: false,
                  decoration: const InputDecoration(labelText: 'Mật khẩu mới')),
              ],
              const SizedBox(height: 16),
              FilledButton(onPressed: busy ? null : confirm, child: const Text('Xác nhận')),
            ],
            if (busy) const Padding(padding: EdgeInsets.all(12), child: Center(child: CircularProgressIndicator())),
            if (error != null) Padding(padding: const EdgeInsets.only(top: 12),
              child: Text(error!, style: TextStyle(color: Theme.of(context).colorScheme.error))),
          ],
        ]),
      ),
    ))),
  );
}
