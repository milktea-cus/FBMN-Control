import 'dart:async';
import 'package:flutter/material.dart';
import 'account_setup.dart';
import 'session_store.dart';
import 'control_api.dart';
import 'registry_pages.dart';
import 'ui.dart';
import 'update_page.dart';

void main(){
  const origin=String.fromEnvironment('FBMN_CONTROL_API_ORIGIN');
  runApp(ControlApp(client:HttpControlClient(),origin:origin,
    store:safeHttps(origin,originOnly:true)==null?null:const AndroidControlSessionStore()));
}
class ControlApp extends StatefulWidget {
  const ControlApp({super.key,required this.client,this.store,this.origin=''});
  final ControlClient client;
  final ControlSessionStore? store;
  final String origin;
  @override State<ControlApp> createState()=>_ControlAppState();
}
class _ControlAppState extends State<ControlApp> with WidgetsBindingObserver {
  late final ControlSession session=ControlSession(widget.client,store:widget.store,origin:widget.origin);
  final navigator=GlobalKey<NavigatorState>();
  bool restoring=false,clearing=false,backgrounded=false,rechecking=false;
  String? restoreError;
  @override void initState(){
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    if(widget.store!=null)unawaited(restore());
  }
  Future<void> restore()async{
    if(restoring||clearing)return;
    setState((){restoring=true;restoreError=null;});
    try{await session.restore();}
    catch(e){if(mounted)restoreError=failureMessage(e);}
    finally{if(mounted)setState(()=>restoring=false);}
  }
  @override void didChangeAppLifecycleState(AppLifecycleState state){
    if(state==AppLifecycleState.paused||state==AppLifecycleState.hidden){
      backgrounded=true;
    }else if(state==AppLifecycleState.resumed&&backgrounded){
      backgrounded=false;
      if(session.authenticated&&!clearing&&!rechecking)unawaited(revalidate());
    }
  }
  Future<void> revalidate()async{
    rechecking=true;
    try{await session.call('list',{'query':'','offset':0,'filter':'ALL'});}
    catch(_){if(mounted)invalidated();}
    finally{rechecking=false;}
  }
  void invalidated(){
    if(!session.authenticated&&mounted){
      navigator.currentState?.popUntil((route)=>route.isFirst);
      setState((){
        if(session.storageClearRequired)restoreError='Chưa xóa được phiên đã lưu. Hãy thử lại.';
      });
    }
  }
  Future<void> logout()async{
    if(clearing)return;
    setState(()=>clearing=true);
    try{
      await session.signOut();
      if(mounted){restoreError=null;invalidated();}
    }catch(e){
      if(mounted){
        if(e is ControlFailure&&e.code=='storage'){
          restoreError='Chưa xóa được phiên đã lưu. Hãy thử đăng xuất lại.';
          invalidated();
        }else{
          restoreError=null;invalidated();
          final c=navigator.currentContext;
          if(c!=null&&c.mounted){
            ScaffoldMessenger.maybeOf(c)?.showSnackBar(
              const SnackBar(content:Text('Đã xóa phiên trên thiết bị; chưa xác nhận thu hồi phía máy chủ.')));
          }
        }
      }
    }finally{if(mounted)setState(()=>clearing=false);}
  }
  @override void dispose(){WidgetsBinding.instance.removeObserver(this);session.clear();widget.client.close();super.dispose();}
  Widget recovery()=>Scaffold(body:SafeArea(child:Center(child:Padding(
    padding:const EdgeInsets.all(24),child:Column(mainAxisSize:MainAxisSize.min,children:[
      const Text('Khôi phục phiên FBMN Control',textAlign:TextAlign.center),
      const SizedBox(height:16),
      if(restoring||clearing)const CircularProgressIndicator()
      else ...[
        Text(restoreError??'',textAlign:TextAlign.center),
        const SizedBox(height:12),
        FilledButton(onPressed:restore,child:const Text('Thử lại')),
        TextButton(onPressed:logout,child:const Text('Đăng xuất')),
      ],
    ])))));
  @override Widget build(BuildContext context)=>MaterialApp(
    navigatorKey:navigator,debugShowCheckedModeBanner:false,title:'FBMN Control',
    theme:ThemeData(useMaterial3:true,colorScheme:ColorScheme.fromSeed(seedColor:purple,surface:Colors.white),
      scaffoldBackgroundColor:const Color(0xfff4f0fb),appBarTheme:const AppBarTheme(backgroundColor:Color(0xfff4f0fb),foregroundColor:ink),
      inputDecorationTheme:InputDecorationTheme(filled:true,fillColor:Colors.white,border:OutlineInputBorder(borderRadius:BorderRadius.circular(16))),
      cardTheme:CardThemeData(color:Colors.white,elevation:0,shape:RoundedRectangleBorder(borderRadius:BorderRadius.circular(20)))),
    home:restoring||clearing||restoreError!=null?recovery():session.authenticated?RegistryHome(session:session,onInvalid:invalidated,onLogout:logout):
      SignInPage(session:session,onSuccess:(){if(mounted)setState((){});}));
}
class SignInPage extends StatefulWidget {
  const SignInPage({super.key,required this.session,required this.onSuccess});
  final ControlSession session;
  final VoidCallback onSuccess;
  @override State<SignInPage> createState()=>_SignInPageState();
}
class _SignInPageState extends State<SignInPage>{
  final address=TextEditingController(),password=TextEditingController();
  bool busy=false,hidden=true;
  String? error;
  Future<void> login()async{
    if(busy||address.text.trim().isEmpty||password.text.isEmpty)return;
    final secret=password.text;password.clear();
    setState((){busy=true;error=null;});
    try{await widget.session.signIn(address.text,secret);if(mounted)widget.onSuccess();}
    catch(e){if(mounted)setState(()=>error=failureMessage(e));}
    finally{if(mounted)setState(()=>busy=false);}
  }
  void accountSetup(bool resetPassword){
    password.clear();
    Navigator.of(context).push(MaterialPageRoute<void>(builder:(_)=>AccountSetupPage(
      client:widget.session.api,resetPassword:resetPassword,initialEmail:address.text)));
  }
  @override void dispose(){address.dispose();password.dispose();super.dispose();}
  @override Widget build(BuildContext context)=>Scaffold(body:SafeArea(child:Center(child:SingleChildScrollView(
    padding:const EdgeInsets.all(24),child:ConstrainedBox(constraints:const BoxConstraints(maxWidth:440),child:Column(children:[
      Image.asset('assets/branding/fbmn-transparent-logo.webp',height:88,fit:BoxFit.contain),
      const SizedBox(height:20),Text('FBMN Control',style:Theme.of(context).textTheme.headlineMedium?.copyWith(color:purple,fontWeight:FontWeight.bold)),
      const Text('Quản trị hệ thống nhà phân phối',textAlign:TextAlign.center),
      const SizedBox(height:24),Glass(child:Padding(padding:const EdgeInsets.all(20),child:Column(crossAxisAlignment:CrossAxisAlignment.stretch,children:[
        TextField(controller:address,enabled:!busy,keyboardType:TextInputType.emailAddress,autocorrect:false,decoration:const InputDecoration(labelText:'Email Super Admin')),
        const SizedBox(height:12),TextField(controller:password,enabled:!busy,obscureText:hidden,enableSuggestions:false,autocorrect:false,
          onSubmitted:(_)=>login(),decoration:InputDecoration(labelText:'Mật khẩu',suffixIcon:IconButton(onPressed:()=>setState(()=>hidden=!hidden),icon:Icon(hidden?Icons.visibility:Icons.visibility_off)))),
        if(error!=null)Padding(padding:const EdgeInsets.only(top:12),child:Text(error!,style:TextStyle(color:Theme.of(context).colorScheme.error))),
        const SizedBox(height:20),FilledButton(onPressed:busy?null:login,child:Text(busy?'Đang xác thực…':'Đăng nhập')),
        TextButton(onPressed:busy?null:()=>accountSetup(false),child:const Text('Xác minh email')),
        TextButton(onPressed:busy?null:()=>accountSetup(true),child:const Text('Đặt / quên mật khẩu')),
        const SizedBox(height:8),const Text('Chỉ tài khoản được cấp quyền. Không đăng ký công khai.',textAlign:TextAlign.center),
      ]))),const SizedBox(height:16),TextButton.icon(onPressed:()=>Navigator.of(context).push(MaterialPageRoute<void>(builder:(_)=>const UpdatePage())),icon:const Icon(Icons.system_update),label:const Text('Kiểm tra cập nhật')),
    ]))))));
}
