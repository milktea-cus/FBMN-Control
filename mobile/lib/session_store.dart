import 'package:flutter/services.dart';
import 'control_api.dart';

/// Android Keystore-backed storage. Never persists password or OTP.
class AndroidControlSessionStore implements ControlSessionStore {
  const AndroidControlSessionStore();
  static const _channel = MethodChannel('vn.fbmn.control/session');
  @override
  Future<Json?> read() async {
    final record = await _channel.invokeMapMethod<String, dynamic>('read');
    return record == null ? null : Map<String, dynamic>.from(record);
  }
  @override
  Future<void> write(Json record) => _channel.invokeMethod<void>('write', record);
  @override
  Future<void> clear() => _channel.invokeMethod<void>('clear');
}
