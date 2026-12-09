import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'control_api.dart';
import 'ui.dart';

class RegistryToolsPage extends StatefulWidget {
  const RegistryToolsPage({super.key,required this.session,required this.onInvalid,this.instanceId});
  final ControlSession session;
  final VoidCallback onInvalid;
  final String? instanceId;
  @override State<RegistryToolsPage> createState()=>_RegistryToolsPageState();
}
class _RegistryToolsPageState extends State<RegistryToolsPage> {
  static const channel=MethodChannel('vn.fbmn.control/export');
  bool busy=false;
  String? error;
  Json? exported,bundle;
  Future<void> load(String action)async{
    if(busy)return;
    setState((){busy=true;error=null;exported=null;bundle=null;});
    try{
      if(!await ensureFresh(context,widget.session)||!mounted)return;
      final result=await widget.session.call(action,{'instanceId':widget.instanceId});
      if(!mounted)return;
      if(action=='export'){
        final snapshot=jsonMap(result['snapshot']),entries=snapshot['entries'],hash=result['sha256'];
        if(snapshot['schemaVersion']!=1||snapshot['kind']!='fbmn-registry-metadata'||entries is! List||
            snapshot['count']!=entries.length||hash is! String||!RegExp(r'^[a-f0-9]{64}$').hasMatch(hash)) {
          throw const ControlFailure('invalid_response');
        }
        if(widget.instanceId!=null&&(entries.length!=1||jsonMap(entries.single)['instanceId']!=widget.instanceId)) {
          throw const ControlFailure('invalid_response');
        }
        setState(()=>exported=result);
      }else{
        final files=jsonMap(result['files']);
        if(result['instanceId']!=widget.instanceId||result['schemaVersion']!=1||result['productionEnabled']!=false||
            files.length!=2||!files.containsKey('config/instance.json')||!files.containsKey('backend/instance.public.json')) {
          throw const ControlFailure('invalid_response');
        }
        final manifest=jsonMap(files['config/instance.json']),profile=jsonMap(files['backend/instance.public.json']);
        if(manifest['productionEnabled']!=false||jsonMap(manifest['connector'])['enabled']!=false||
            manifest['instanceId']!=widget.instanceId||profile['instanceId']!=widget.instanceId) {
          throw const ControlFailure('invalid_response');
        }
        setState(()=>bundle=result);
      }
    }catch(e){if(mounted){setState(()=>error=failureMessage(e));widget.onInvalid();}}
    finally{if(mounted)setState(()=>busy=false);}
  }
  Future<void> share(String kind,Object value)async{
    if(busy)return;
    setState(()=>busy=true);
    try{
      if(!await confirm(context,'Lưu hoặc chia sẻ JSON','File có metadata hạ tầng và có thể có thông tin Owner. Chỉ chọn nơi lưu được kiểm soát. File không chứa token, mã ghép nối hoặc khóa ký.'))return;
      if(!mounted||!widget.session.authenticated)return;
      await channel.invokeMethod<void>('share',{'kind':kind,'json':jsonEncode(value)});
    }catch(e){if(mounted)message(context,failureMessage(e));}
    finally{if(mounted)setState(()=>busy=false);}
  }
  @override Widget build(BuildContext context)=>Scaffold(
    appBar:AppBar(title:Text(widget.instanceId==null?'Xuất Registry':'Cấu hình & xuất hồ sơ')),
    body:ListView(padding:const EdgeInsets.all(16),children:[
      Section(widget.instanceId??'Toàn bộ Registry',[
        const Text('Bản xuất metadata dùng để đối chiếu. Không thay thế backup database và không phục hồi credential đang hoạt động.'),
        FilledButton.icon(onPressed:busy?null:()=>load('export'),icon:const Icon(Icons.download),label:const Text('Tạo bản xuất metadata')),
        if(widget.instanceId!=null)OutlinedButton.icon(onPressed:busy?null:()=>load('onboarding'),
          icon:const Icon(Icons.settings),label:const Text('Sinh cấu hình từ hồ sơ NPP')),
      ]),
      if(busy)const LinearProgressIndicator(),
      if(error!=null)Section('Chưa thực hiện được',[Text(error!)]),
      if(exported!=null)Section('Bản xuất đã nhận',[
        InfoRow('Số NPP',jsonMap(exported!['snapshot'])['count']),InfoRow('Thời điểm',jsonMap(exported!['snapshot'])['exportedAt']),
        InfoRow('SHA-256 của snapshot',exported!['sha256']),
        const Text('Giữ nguyên snapshot và checksum trong cùng file. Đây không phải xác nhận đã sao lưu Turso production.'),
        FilledButton.icon(onPressed:busy?null:()=>share('registry',exported!),icon:const Icon(Icons.share),label:const Text('Lưu / chia sẻ file JSON')),
      ]),
      if(bundle!=null)...[
        Section('Hai file công khai, không nhập lại URL/ID',[
          const Text('Commit hai file vào đúng repo NPP qua PR. Manifest vẫn khóa production và Connector. Không chép secret vào file này.'),
          InfoRow('NPP',bundle!['instanceId']),
        ]),
        for(final entry in jsonMap(bundle!['files']).entries)Section(entry.key,[
          SelectableText(const JsonEncoder.withIndent('  ').convert(entry.value),style:const TextStyle(fontFamily:'monospace',fontSize:12)),
          OutlinedButton.icon(onPressed:busy?null:()=>share(entry.key=='config/instance.json'?'instance':'runtime',entry.value),
            icon:const Icon(Icons.share),label:const Text('Lưu / chia sẻ file')),
        ]),
        const Section('Ghép nối riêng',[
          Text('Cấp mã dùng một lần trong hồ sơ NPP. Đưa mã vào secret của đúng backend; xóa mã sau enroll. Khóa bọc credential, token DB và khóa ký luôn nằm ngoài Git.'),
        ]),
      ],
    ]),
  );
}
