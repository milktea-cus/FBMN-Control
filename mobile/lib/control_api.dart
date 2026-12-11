import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

typedef Json = Map<String, dynamic>;
Json jsonMap(Object? value) {
  if (value is! Map<String, dynamic>) {
    throw const ControlFailure('invalid_response');
  }
  return value;
}
List<Json> jsonRows(Object? value) {
  if (value is! List) throw const ControlFailure('invalid_response');
  return value.map(jsonMap).toList(growable: false);
}
String display(Object? value) => value == null || value == '' ? '—' : value.toString();
class ControlFailure implements Exception {
  const ControlFailure(this.code, [this.status = 0]);
  final String code;
  final int status;
  String get message => switch (code) {
    'storage' => 'Không thể truy cập phiên đã lưu. Thử lại hoặc chủ động đăng xuất.',
    'session_changed' => 'Phiên đã thay đổi. Vui lòng thử lại thao tác.',
    'not_configured' => 'Chưa cấu hình máy chủ FBMN Control.',
    'unauthorized' => 'Phiên không hợp lệ hoặc không có quyền Super Admin.',
    'reauth_required' => 'Cần đăng nhập lại. Chưa tự gửi lại thao tác.',
    'state_conflict' => 'Trạng thái đã thay đổi hoặc chưa đủ điều kiện. Hãy tải lại.',
    'rate_limited' => 'Quá nhiều yêu cầu. Vui lòng thử lại sau.',
    'invalid_request' => 'Thông tin không hợp lệ. Kiểm tra các trường đã nhập.',
    'not_found' => 'Không tìm thấy hồ sơ.',
    'auth_unavailable' => 'Dịch vụ xác thực chưa khả dụng.',
    'account_verification_failed' => 'Chưa xác nhận được mã hoặc thay đổi tài khoản. Kiểm tra mã và thử lại; chưa tự gửi lại yêu cầu.',
    'invalid_response' => 'Phản hồi không hợp lệ.',
    'onboarding_metadata_missing' => 'Hồ sơ còn thiếu Prisma workspace, loại chủ repo hoặc ID người phát hành.',
    'export_too_large' => 'Bản xuất quá lớn. Hãy xuất riêng từng NPP; dữ liệu chưa bị cắt bớt.',
    _ => 'Không xác định được kết quả. Tải lại hồ sơ trước khi thử lại.',
  };
}
Uri? safeHttps(String raw, {bool originOnly = false}) {
  if (raw.length > 500 || !RegExp(r'^https://[a-z0-9.-]+(?:/[A-Za-z0-9_.~/-]*)?$').hasMatch(raw)) return null;
  final u = Uri.tryParse(raw);
  if (u == null || u.scheme != 'https' || u.userInfo.isNotEmpty ||
      u.hasPort || u.hasQuery || u.hasFragment || u.host.contains('tando') ||
      u.host.contains('tan-do') || raw.split('/').any((s) => s == '.' || s == '..')) { return null; }
  final labels = u.host.split('.');
  final label = RegExp(r'^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$');
  if (labels.length < 2 || labels.any((s) => !label.hasMatch(s)) ||
      !RegExp(r'^[a-z]').hasMatch(labels.last) ||
      {'localhost','local','internal','invalid','test'}.contains(labels.last)) { return null; }
  if (originOnly && raw != u.origin) return null;
  return u;
}
String? inviteLink(Json route, String trustedOrigin) {
  final c = route['code'], raw = route['link'];
  if (route['state'] != 'ACTIVE' || c is! String || raw is! String ||
      !RegExp(r'^[A-Z0-9][A-Z0-9_-]{2,47}$').hasMatch(c) ||
      safeHttps(trustedOrigin, originOnly:true)==null ||
      raw != '$trustedOrigin/npp/$c' || safeHttps(raw)==null) { return null; }
  return raw;
}
abstract interface class ControlClient {
  Future<Json> post(String action, Json body, {String? token});
  void close();
}
class HttpControlClient implements ControlClient {
  HttpControlClient({String origin = const String.fromEnvironment('FBMN_CONTROL_API_ORIGIN')})
      : _origin = safeHttps(origin, originOnly:true);
  final Uri? _origin;
  final Set<HttpClient> _active = {};
  bool _closed=false;
  static const _actions = {'sign-in','sign-out','request-verification','verify-email','request-password-reset','reset-password','list','detail','create','pair','attest-initial-owner','command','route','export','onboarding'};
  @override
  Future<Json> post(String action, Json body, {String? token}) async {
    final origin = _origin;
    if (origin == null) throw const ControlFailure('not_configured');
    if (!_actions.contains(action)) throw const ControlFailure('invalid_request');
    if (token != null && (token.isEmpty || token.length > 2048 ||
        !RegExp(r'^[A-Za-z0-9._~%+=/-]+$').hasMatch(token))) {
      throw const ControlFailure('unauthorized',401);
    }
    if(_closed)throw const ControlFailure('unavailable');
    final http=HttpClient()..connectionTimeout=const Duration(seconds:8);
    _active.add(http);
    try {
      return await _request(http,origin, action, body, token).timeout(const Duration(seconds:18));
    } on ControlFailure { rethrow; } catch (_) {
      throw const ControlFailure('unavailable');
    }finally{_active.remove(http);http.close(force:true);}
  }
  Future<Json> _request(HttpClient http,Uri origin, String action, Json body, String? token) async {
    final req = await http.postUrl(origin.resolve('/admin/v1/$action'));
    req.followRedirects=false;
    req.headers.contentType=ContentType.json;
    req.headers.set(HttpHeaders.acceptHeader,'application/json');
    if (token!=null) req.headers.set(HttpHeaders.authorizationHeader,'Bearer $token');
    req.write(jsonEncode(body));
    final res = await req.close();
    final bytes = BytesBuilder(copy:false);
    await for(final chunk in res) {
      if (bytes.length+chunk.length>4*1024*1024) {
        throw const ControlFailure('invalid_response');
      }
      bytes.add(chunk);
    }
    if(res.statusCode>=300&&res.statusCode<400) throw const ControlFailure('invalid_response');
    if(res.headers.contentType?.mimeType!='application/json') throw const ControlFailure('invalid_response');
    final data=jsonMap(jsonDecode(utf8.decode(bytes.takeBytes())));
    if(res.statusCode!=200){
      final error=data['error'];
      throw ControlFailure(error is String?error:'unavailable',res.statusCode);
    }
    return data;
  }
  @override
  void close(){_closed=true;for(final http in _active){http.close(force:true);}_active.clear();}
}
abstract interface class ControlSessionStore {
  Future<Json?> read();
  Future<void> write(Json record);
  Future<void> clear();
}

class ControlSession {
  ControlSession(this.api,{this.store,this.origin=''}) {
    if(store!=null&&safeHttps(origin,originOnly:true)==null) {
      // Debug builds have no production origin. Never save an unbound token.
      throw const ControlFailure('not_configured');
    }
  }
  final ControlClient api;
  final ControlSessionStore? store;
  final String origin;
  String? _token,_pendingToken;
  String? email,subject;
  DateTime? _signedAt;
  int _epoch=0;
  bool storageClearRequired=false;
  Future<void> _storage=Future<void>.value();
  bool get authenticated => _token!=null;
  bool get fresh => _signedAt!=null && DateTime.now().difference(_signedAt!)<const Duration(minutes:4);
  bool _validToken(Object? value)=>value is String&&value.length<=2048&&RegExp(r'^[A-Za-z0-9._~%+=/-]+$').hasMatch(value);
  bool _validActor(Object? id,Object? address)=>id is String&&id.isNotEmpty&&id.length<=200&&
    address is String&&address.isNotEmpty&&address.length<=254;
  Future<void> _persist(Future<void> Function() operation) {
    final next=_storage.then((_) async {
      try { await operation(); } on ControlFailure { rethrow; } catch (_) { throw const ControlFailure('storage'); }
    });
    _storage=next.then<void>((_) {},onError:(Object _,StackTrace _){});
    return next;
  }
  Future<void> _discard() async {
    clear();
    storageClearRequired=true;
    await _persist(() async { await store?.clear(); });
    storageClearRequired=false;
  }
  /// Verify the stored credential with the existing authorized read endpoint.
  /// Transient errors never erase the encrypted session. No cached privileges.
  Future<void> restore() async {
    final target=store;
    if(storageClearRequired){await _discard();return;}
    if(target==null)return;
    final epoch=++_epoch;
    _pendingToken=null;
    await _storage;
    Json? saved;
    try { saved=await target.read(); } catch (_) { throw const ControlFailure('storage'); }
    if(epoch!=_epoch||saved==null)return;
    final token=saved['token'],id=saved['subject'],address=saved['email'];
    if(saved['origin']!=origin||!_validToken(token)||!_validActor(id,address)) {
      throw const ControlFailure('storage');
    }
    // Keep a validated saved credential solely for explicit revocation while offline.
    _pendingToken=token as String;
    try {
      final reply=await api.post('list',{'query':'','offset':0,'filter':'ALL'},token:token);
      if(epoch!=_epoch)return;
      jsonRows(reply['instances']);
      if(reply['total'] is! int)throw const ControlFailure('invalid_response');
      _pendingToken=null;
      _token=token;subject=id as String;email=address as String;
      _signedAt=null; // Restoring is not fresh password authentication.
    } on ControlFailure catch(e) {
      if(epoch==_epoch&&e.status==401&&e.code=='unauthorized'){
        await _discard();
      }else if(epoch==_epoch){
        rethrow;
      }
    }
  }
  Future<void> signIn(String address,String password,{bool sameIdentity=false}) async {
    if(storageClearRequired)throw const ControlFailure('storage');
    final epoch=++_epoch;
    final prior=_token;
    final priorSubject=subject,priorEmail=email;
    final result=await api.post('sign-in',{'email':address.trim().toLowerCase(),'password':password});
    final actor=jsonMap(result['actor']),next=result['sessionToken'];
    if(!_validToken(next)||!_validActor(actor['subject'],actor['email'])||actor['email']!=address.trim().toLowerCase()) {
      throw const ControlFailure('invalid_response');
    }
    final token=next as String;
    try {
      if(epoch!=_epoch || (sameIdentity&&(priorSubject!=actor['subject']||priorEmail!=actor['email']))) {
        throw const ControlFailure('unauthorized',401);
      }
      await _persist(() async {
        if(epoch!=_epoch)throw const ControlFailure('session_changed');
        await store?.write({'origin':origin,'token':token,'subject':actor['subject'],'email':actor['email']});
      });
      if(epoch!=_epoch)throw const ControlFailure('session_changed');
      _pendingToken=null;
      _token=token;subject=actor['subject'] as String;email=actor['email'] as String;
      _signedAt=DateTime.now();
    }catch(_){
      if(token!=prior) {
        try { await api.post('sign-out',{},token:token); } catch (_) {}
      }
      rethrow;
    }
    if(prior!=null&&prior!=token){
      try{await api.post('sign-out',{},token:prior);}catch(_){}
    }
  }
  Future<Json> call(String action,Json body) async {
    final token=_token,epoch=_epoch;
    if(token==null)throw const ControlFailure('unauthorized',401);
    try {
      final result=await api.post(action,body,token:token);
      if(epoch!=_epoch)throw const ControlFailure('session_changed');
      return result;
    } on ControlFailure catch(e){
      if(epoch==_epoch&&e.status==401&&e.code=='unauthorized')await _discard();
      if(epoch==_epoch&&e.code=='reauth_required')_signedAt=null;
      rethrow;
    }
  }
  // In-memory fence only: disposing an app is NOT a logout.
  void clear(){_epoch++;_token=null;_pendingToken=null;email=null;subject=null;_signedAt=null;}
  Future<void> signOut()async{
    final token=_token??_pendingToken;
    Object? localError;
    try{await _discard();}catch(e){localError=e;}
    try{
      if(token!=null)await api.post('sign-out',{},token:token);
    }finally{
      if(localError!=null)throw localError;
    }
  }
}
