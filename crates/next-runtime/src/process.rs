//! Process-hosted Runtime. Each request uses a private Unix socket connection;
//! watches keep their connection until the receiver is dropped.
use std::{collections::HashSet,path::{Path,PathBuf},sync::{Arc,Mutex,atomic::{AtomicBool,AtomicU64,Ordering}},time::Duration};
use async_trait::async_trait;
use serde::{Serialize,Deserialize,de::DeserializeOwned};
use serde_json::{Value,json};
use tokio::{io::{AsyncBufReadExt,AsyncWriteExt,BufReader},net::{UnixListener,UnixStream},sync::{mpsc,RwLock,Notify}};
use crate::{embedded::EmbeddedRuntime,runtime::{ChatId,CommandStatus,QueueAction,Runtime,RuntimeError,RuntimeEvent,SendOutcome},search::SearchKind};
use mast_doc::SessionCommandPayload;
use mast_proto::{Chat,ChatConfig,RunRequest,Session};
use std::os::fd::AsRawFd;

const PROTOCOL:u32=1;
const SOCKET:&str="engine.sock";
const STARTUP_TIMEOUT:Duration=Duration::from_secs(20);
// A timed-out or failed startup must not leave its detached host behind.
struct StartingChild(Option<std::process::Child>);
impl Drop for StartingChild {fn drop(&mut self) {if let Some(child)=self.0.as_mut() {let _=child.kill();let _=child.wait();}}}

async fn startup_lock(profile:&Path)->Result<std::fs::File,RuntimeError> {
    // Serialize starters across shell processes so only the owner spawns a host.
    use std::os::unix::fs::OpenOptionsExt;
    std::fs::create_dir_all(profile.join("runtime"))?;
    let file=std::fs::OpenOptions::new().create(true).write(true).mode(0o600).custom_flags(libc::O_NOFOLLOW).open(profile.join("runtime/startup.lock"))?;
    tokio::task::spawn_blocking(move || {
        if unsafe {libc::flock(file.as_raw_fd(),libc::LOCK_EX)} != 0 {return Err(std::io::Error::last_os_error().into())}
        Ok(file)
    }).await.map_err(error)?
}

async fn wait_for_ready(mut signal:UnixStream)->Result<(),RuntimeError> {
    use tokio::io::AsyncReadExt;
    let mut byte=[0];
    if signal.read_exact(&mut byte).await.is_ok() && byte==[b'R'] {return Ok(())}
    Err(error("Mast Next engine exited before startup; check the runtime port and profile"))
}
static CLIENT_SEQUENCE:AtomicU64=AtomicU64::new(1);
fn error(e:impl std::fmt::Display)->RuntimeError {RuntimeError::Engine(e.to_string())}
#[derive(Serialize,Deserialize)]
#[serde(tag="method",content="arguments")]
enum Request {
    Hello, Lease {id:String}, Drain {ignore:Option<String>},
    Upload {upload_id:String,file_name:String,data:String},
    ReadAttachment {id:String,path:String,offset:u64},
    Search {id:String,checkout:String,kind:SearchKind},
    Harnesses, Models {harness:String}, Interrupted, Resume {id:String}, Dismiss {id:String}, Retry {id:String,entry:String},
    WatchQueue {id:String}, Queue {id:String,action:QueueAction},
    QueueMessageWithId {id:String,message_id:String,text:String},
    Send {id:String,operation:String,request:RunRequest,message:String},
    Create {id:String,cwd:PathBuf,config:Option<ChatConfig>},
    Command {id:String,operation:String,command:SessionCommandPayload},
    CommandStatus {id:String,command:String}, WatchCommandStatus {id:String,command:String},
    WatchChats, WatchSessions, Session {id:String}, LastCompleted {id:String},
    WatchTranscript {id:String}, WatchEvents {id:String,after:u64},
}
#[derive(Serialize,Deserialize)]
struct Reply {value:Value,error:Option<String>}
impl Reply {
    fn success<T:Serialize>(value:T)->Self {match serde_json::to_value(value) {Ok(value)=>Self {value,error:None},Err(e)=>Self {value:Value::Null,error:Some(e.to_string())}}}
    fn failure(e:impl std::fmt::Display)->Self {Self {value:Value::Null,error:Some(e.to_string())}}
}
async fn write_reply<W:AsyncWriteExt+Unpin>(writer:&mut W,reply:&Reply)->Result<(),RuntimeError> {
    let mut bytes=serde_json::to_vec(reply).map_err(error)?;bytes.push(b'\n');writer.write_all(&bytes).await?;Ok(())
}
async fn read_reply<R:AsyncBufReadExt+Unpin>(reader:&mut R)->Result<Value,RuntimeError> {
    let mut line=String::new();if reader.read_line(&mut line).await?==0{return Err(error("Engine connection closed"))}
    let reply:Reply=serde_json::from_str(&line).map_err(error)?;
    if let Some(message)=reply.error {return Err(error(message))}Ok(reply.value)
}
fn executable_digest(path:&Path)->Result<String,RuntimeError> {
    use sha2::{Digest,Sha256};use std::io::Read;
    let mut file=std::fs::File::open(path)?;let mut hash=Sha256::new();let mut buffer=[0u8;65536];
    loop {let n=file.read(&mut buffer)?;if n==0 {break}hash.update(&buffer[..n]);}Ok(format!("{:x}",hash.finalize()))
}
fn revision(profile:&Path,executable:&Path)->Result<String,RuntimeError> {
    #[cfg(debug_assertions)]
    if let Ok(value)=std::env::var("MAST_NEXT_TEST_ENGINE_REVISION") {
        let temporary=std::env::temp_dir().canonicalize()?;
        if profile.canonicalize()?.starts_with(temporary) {return Ok(value)}
    }
    let _=profile;executable_digest(executable)
}

struct Host {runtime:Arc<dyn Runtime>,quiescence_runtime:Option<Arc<EmbeddedRuntime>>,revision:String,gate:RwLock<()>,draining:AtomicBool,leases:Mutex<HashSet<String>>,stop:Notify}
async fn serve_stream<T:Serialize>(mut source:mpsc::Receiver<T>,writer:&mut tokio::net::unix::OwnedWriteHalf,reader:&mut BufReader<tokio::net::unix::OwnedReadHalf>)->Result<(),RuntimeError> {
    write_reply(writer,&Reply::success(true)).await?;
    loop {tokio::select! {
        item=source.recv()=>match item {Some(item)=>write_reply(writer,&Reply::success(item)).await?,None=>break},
        closed=reader.fill_buf()=>match closed {Ok([])|Err(_)=>break,Ok(_)=>return Err(error("Unexpected stream input"))},
    }}Ok(())
}
async fn serve_result_stream<T:Serialize>(mut source:mpsc::Receiver<Result<T,RuntimeError>>,writer:&mut tokio::net::unix::OwnedWriteHalf,reader:&mut BufReader<tokio::net::unix::OwnedReadHalf>)->Result<(),RuntimeError> {
    write_reply(writer,&Reply::success(true)).await?;
    loop {tokio::select! {
        item=source.recv()=>match item {Some(Ok(item))=>write_reply(writer,&Reply::success(item)).await?,Some(Err(e))=>{write_reply(writer,&Reply::failure(e)).await?;break},None=>break},
        closed=reader.fill_buf()=>match closed {Ok([])|Err(_)=>break,Ok(_)=>return Err(error("Unexpected stream input"))},
    }}Ok(())
}
async fn handle(stream:UnixStream,host:Arc<Host>)->Result<(),RuntimeError> {
    let (reader,mut writer)=stream.into_split();let mut reader=BufReader::new(reader);let mut line=String::new();
    if reader.read_line(&mut line).await?==0{return Ok(())}
    let request:Request=match serde_json::from_str(&line) {Ok(request)=>request,Err(e)=>{write_reply(&mut writer,&Reply::failure(e)).await?;return Ok(())}};
    if matches!(request,Request::Hello) {write_reply(&mut writer,&Reply::success(json!({"protocol":PROTOCOL,"revision":host.revision,"pid":std::process::id()}))).await?;return Ok(())}
    if let Request::Lease {ref id}=request {
        let guard=host.gate.read().await;
        if host.draining.load(Ordering::SeqCst) {write_reply(&mut writer,&Reply::failure("Engine is upgrading")).await?;return Ok(())}
        let inserted={host.leases.lock().unwrap_or_else(|e|e.into_inner()).insert(id.clone())};
        if !inserted {write_reply(&mut writer,&Reply::failure("Duplicate engine client")).await?;return Ok(())}
        if let Err(e)=write_reply(&mut writer,&Reply::success(true)).await {host.leases.lock().unwrap_or_else(|e|e.into_inner()).remove(id);return Err(e)}
        drop(guard);let _=reader.fill_buf().await;host.leases.lock().unwrap_or_else(|e|e.into_inner()).remove(id);return Ok(())
    }
    if let Request::Drain {ref ignore}=request {
        let _guard=host.gate.write().await;
        let other_clients={host.leases.lock().unwrap_or_else(|e|e.into_inner()).iter().any(|id|Some(id)!=ignore.as_ref())};
        if other_clients {write_reply(&mut writer,&Reply::failure("Close the other Mast Next app before upgrading its engine")).await?;return Ok(())}
        if !host.quiescence_runtime.as_ref().ok_or_else(||error("Engine idle state is unavailable"))?.is_quiescent().await? {write_reply(&mut writer,&Reply::failure("Engine upgrade is waiting for running or queued chats to finish" )).await?;return Ok(())}
        host.draining.store(true,Ordering::SeqCst);write_reply(&mut writer,&Reply::success(true)).await?;host.stop.notify_one();return Ok(())
    }
    let guard=host.gate.read().await;
    if host.draining.load(Ordering::SeqCst) {write_reply(&mut writer,&Reply::failure("Engine is upgrading")).await?;return Ok(())}
    let runtime=&host.runtime;
    macro_rules! value {($expr:expr)=>{{let reply=match $expr.await {Ok(v)=>Reply::success(v),Err(e)=>Reply::failure(e)};write_reply(&mut writer,&reply).await?;}}}
    macro_rules! watch {($expr:expr)=>{{match $expr.await {Ok(rx)=>{drop(guard);return serve_stream(rx,&mut writer,&mut reader).await},Err(e)=>write_reply(&mut writer,&Reply::failure(e)).await?}}}}
    macro_rules! watch_result {($expr:expr)=>{{match $expr.await {Ok(rx)=>{drop(guard);return serve_result_stream(rx,&mut writer,&mut reader).await},Err(e)=>write_reply(&mut writer,&Reply::failure(e)).await?}}}}
    match request {
        Request::Upload{upload_id,file_name,data}=>value!(runtime.upload_attachment(&upload_id,&file_name,&data)),
        Request::ReadAttachment{id,path,offset}=>value!(runtime.read_attachment_chunk(&ChatId(id),&path,offset)),
        Request::Search{id,checkout,kind}=>watch!(runtime.workspace_search(&ChatId(id),&checkout,kind)),
        Request::Harnesses=>value!(runtime.list_harnesses()),Request::Models{harness}=>value!(runtime.list_models(&harness)),
        Request::Interrupted=>value!(runtime.interrupted_runs()),Request::Resume{id}=>value!(runtime.resume_interrupted_run(&ChatId(id))),
        Request::Dismiss{id}=>value!(runtime.dismiss_interrupted_run(&ChatId(id))),Request::Retry{id,entry}=>value!(runtime.retry_errored_turn(&ChatId(id),&entry)),
        Request::WatchQueue{id}=>watch!(runtime.watch_queue(&ChatId(id))),Request::Queue{id,action}=>value!(runtime.queue_action(&ChatId(id),action)),
        Request::QueueMessageWithId{id,message_id,text}=>value!(runtime.queue_message_with_id(&ChatId(id),&message_id,&text)),
        Request::Send{id,operation,request,message}=>value!(runtime.send_message(&ChatId(id),&operation,request,message)),
        Request::Create{id,cwd,config}=>value!(runtime.create_chat(&ChatId(id),cwd,config)),
        Request::Command{id,operation,command}=>value!(runtime.command(&ChatId(id),&operation,command)),
        Request::CommandStatus{id,command}=>value!(runtime.command_status(&ChatId(id),&command)),
        Request::WatchCommandStatus{id,command}=>watch_result!(runtime.watch_command_status(&ChatId(id),&command)),
        Request::WatchChats=>watch!(runtime.watch_chats()),Request::WatchSessions=>watch!(runtime.watch_sessions()),
        Request::Session{id}=>value!(runtime.session(&ChatId(id))),Request::LastCompleted{id}=>value!(runtime.last_completed_turn(&ChatId(id))),
        Request::WatchTranscript{id}=>watch!(runtime.watch_transcript(&ChatId(id))),Request::WatchEvents{id,after}=>watch_result!(runtime.watch_events(&ChatId(id),after)),
        Request::Hello|Request::Lease{..}|Request::Drain{..}=>unreachable!(),
    }Ok(())
}

/// Engine entry point; the existing runtime owns the profile lock for its lifetime.
pub async fn run_host(profile:PathBuf)->Result<(),RuntimeError> {
    let started=std::time::Instant::now();
    use std::os::unix::fs::PermissionsExt;
    let port=match std::env::var("MAST_NEXT_RUNTIME_PORT") {Ok(v)=>Some(v.parse::<u16>().map_err(error)?),Err(std::env::VarError::NotPresent)=>None,Err(e)=>return Err(error(e))};
    let revision=revision(&profile,&std::env::current_exe()?)?;
    if std::env::var_os("MAST_NEXT_STARTUP_TRACE").is_some() {eprintln!("host digest={}ms",started.elapsed().as_millis());}
    let runtime=Arc::new(EmbeddedRuntime::start_auto(profile.join("runtime"),port).await?);
    if std::env::var_os("MAST_NEXT_STARTUP_TRACE").is_some() {eprintln!("host runtime_ready={}ms",started.elapsed().as_millis());}
    let socket=profile.join("runtime").join(SOCKET);
    match std::fs::remove_file(&socket) {Ok(())=>{},Err(e) if e.kind()==std::io::ErrorKind::NotFound=>{},Err(e)=>return Err(e.into())}
    let listener=UnixListener::bind(&socket)?;std::fs::set_permissions(&socket,std::fs::Permissions::from_mode(0o600))?;
    let host=Arc::new(Host {runtime:runtime.clone(),quiescence_runtime:Some(runtime),revision,gate:RwLock::new(()),draining:AtomicBool::new(false),leases:Mutex::new(HashSet::new()),stop:Notify::new()});
    if std::env::var_os("MAST_NEXT_READY_PIPE").is_some() {use std::io::Write;let mut output=std::io::stdout().lock();let _=output.write_all(b"R").and_then(|_|output.flush());}
    loop {tokio::select! {_=host.stop.notified()=>break,result=listener.accept()=>{let (stream,_)=result?;let host=host.clone();tokio::spawn(async move {let _=handle(stream,host).await;});}}}
    drop(listener);std::fs::remove_file(&socket)?;host.runtime.shutdown().await;Ok(())
}

/// A client owns no engine resources; dropping it leaves the host and agents running.
pub struct ProcessRuntime {socket:PathBuf,lease_id:String,lease:Option<BufReader<UnixStream>>}
impl ProcessRuntime {
    async fn attach(&mut self)->Result<(),RuntimeError> {let mut reader=self.request_stream(Request::Lease{id:self.lease_id.clone()}).await?;read_reply(&mut reader).await?;self.lease=Some(reader);Ok(())}
    async fn request_stream(&self,request:Request)->Result<BufReader<UnixStream>,RuntimeError> {
        let mut stream=UnixStream::connect(&self.socket).await?;let mut bytes=serde_json::to_vec(&request).map_err(error)?;bytes.push(b'\n');stream.write_all(&bytes).await?;Ok(BufReader::new(stream))
    }
    async fn call<T:DeserializeOwned>(&self,request:Request)->Result<T,RuntimeError> {
        let mut reader=self.request_stream(request).await?;serde_json::from_value(read_reply(&mut reader).await?).map_err(error)
    }
    async fn watch<T:DeserializeOwned+Send+'static>(&self,request:Request)->Result<mpsc::Receiver<T>,RuntimeError> {
        let mut reader=self.request_stream(request).await?;read_reply(&mut reader).await?;let (tx,rx)=mpsc::channel(32);
        tokio::spawn(async move {loop {tokio::select! {_=tx.closed()=>break,value=read_reply(&mut reader)=>match value.and_then(|v|serde_json::from_value(v).map_err(error)) {Ok(item)=>if tx.send(item).await.is_err(){break},Err(_)=>break}}}});Ok(rx)
    }
    async fn watch_results<T:DeserializeOwned+Send+'static>(&self,request:Request)->Result<mpsc::Receiver<Result<T,RuntimeError>>,RuntimeError> {
        let mut reader=self.request_stream(request).await?;read_reply(&mut reader).await?;let (tx,rx)=mpsc::channel(32);
        tokio::spawn(async move {loop {tokio::select! {_=tx.closed()=>break,value=read_reply(&mut reader)=>{let result=value.and_then(|v|serde_json::from_value(v).map_err(error));let failed=result.is_err();if tx.send(result).await.is_err() || failed {break}}}}});Ok(rx)
    }
    pub async fn connect_or_start(profile:PathBuf)->Result<Self,RuntimeError> {
        tokio::time::timeout(STARTUP_TIMEOUT,Self::connect_or_start_inner(profile)).await.map_err(|_|error("Mast Next engine startup timed out after 20 seconds"))?
    }
    async fn connect_or_start_inner(profile:PathBuf)->Result<Self,RuntimeError> {
        let started=std::time::Instant::now();
        let home=PathBuf::from(std::env::var_os("HOME").ok_or_else(||error("HOME is unavailable"))?);
        crate::embedded::validate_directory(&profile.join("runtime"),&home.join(".zeron"))?;
        crate::embedded::validate_directory(&profile.join("runtime"),&home.join(".mast"))?;
        if let Some(configured)=mast_proto::env::var_os("MAST_DATA_DIR") {crate::embedded::validate_directory(&profile.join("runtime"),Path::new(&configured))?;}
        let _startup_lock=startup_lock(&profile).await?;
        let executable=std::env::var_os("MAST_NEXT_ENGINE_EXECUTABLE").map(PathBuf::from).unwrap_or(std::env::current_exe()?);
        let socket=profile.join("runtime").join(SOCKET);let mut client=Self {socket,lease_id:format!("{}-{}",std::process::id(),CLIENT_SEQUENCE.fetch_add(1,Ordering::Relaxed)),lease:None};
        match std::env::var("MAST_NEXT_RUNTIME_PORT") {Ok(value)=>{let port=value.parse::<u16>().map_err(error)?;if port==0 || port==crate::embedded::MAST_APP_PORT{return Err(error("Invalid Mast Next runtime port"))}},Err(std::env::VarError::NotPresent)=>{},Err(e)=>return Err(error(e))}
        let revision_profile=profile.clone();let revision_executable=executable.clone();
        let mut revision_task=Some(tokio::task::spawn_blocking(move || revision(&revision_profile,&revision_executable)));
        let mut expected_revision=None;
        if let Ok(info)=client.call::<Value>(Request::Hello).await {
            let revision=revision_task.take().unwrap().await.map_err(error)??;
            expected_revision=Some(revision.clone());
            if info["protocol"]!=PROTOCOL {return Err(error("The running engine uses an incompatible protocol; stop it after its chats finish"))}
            if info["revision"]==revision {client.attach().await?;return Ok(client)}
            client.call::<bool>(Request::Drain{ignore:None}).await?;
            let mut stopped=false;
            for _ in 0..200 {if UnixStream::connect(&client.socket).await.is_err() && mast_engine::InstanceLock::holder(&profile.join("runtime")).is_none(){stopped=true;break}tokio::time::sleep(Duration::from_millis(50)).await;}
            if !stopped{return Err(error("The previous engine did not finish stopping"))}
        }
        use std::os::unix::process::CommandExt;
        use std::os::unix::fs::OpenOptionsExt;
        std::fs::create_dir_all(profile.join("runtime"))?;
        let log=std::fs::OpenOptions::new().create(true).append(true).mode(0o600).custom_flags(libc::O_NOFOLLOW).open(profile.join("runtime/engine-host.log"))?;
        let (readiness,host_readiness)=std::os::unix::net::UnixStream::pair()?;
        readiness.set_nonblocking(true)?;
        let readiness=UnixStream::from_std(readiness)?;
        let mut command=std::process::Command::new(executable);
        command.arg("--next-engine-host").arg(&profile).env("MAST_NEXT_READY_PIPE","1").stdin(std::process::Stdio::null()).stdout(std::process::Stdio::from(std::os::fd::OwnedFd::from(host_readiness))).stderr(log);
        // Detach from a terminal session as well as from the app's lifetime.
        unsafe {command.pre_exec(||if libc::setsid()==-1 {Err(std::io::Error::last_os_error())} else {Ok(())});}
        let mut child=StartingChild(Some(command.spawn()?));
        drop(command);
        if std::env::var_os("MAST_NEXT_STARTUP_TRACE").is_some() {eprintln!("startup spawn={}ms",started.elapsed().as_millis());}
        let revision_result=match expected_revision {Some(revision)=>Ok(revision),None=>revision_task.take().unwrap().await.map_err(error).and_then(|result|result)};
        let revision=revision_result?;
        if std::env::var_os("MAST_NEXT_STARTUP_TRACE").is_some() {eprintln!("startup digest={}ms",started.elapsed().as_millis());}
        wait_for_ready(readiness).await?;
        let info=client.call::<Value>(Request::Hello).await?;
        if std::env::var_os("MAST_NEXT_STARTUP_TRACE").is_some() {eprintln!("startup host_connected={}ms",started.elapsed().as_millis());}
        if info["pid"].as_u64()!=Some(u64::from(child.0.as_ref().unwrap().id())) || info["protocol"]!=PROTOCOL || info["revision"]!=revision {return Err(error("A different engine owns the profile"))}
        client.attach().await?;
        let mut running=child.0.take().unwrap();std::thread::spawn(move || {let _=running.wait();});
        Ok(client)
    }
    /// Stop only after all chats, durable commands and queues are idle.
    pub async fn stop_if_idle(&self)->Result<(),RuntimeError>{self.call::<bool>(Request::Drain{ignore:Some(self.lease_id.clone())}).await.map(|_|())}
}
#[async_trait]
impl Runtime for ProcessRuntime {
    async fn read_attachment_chunk(&self,id:&ChatId,path:&str,offset:u64)->Result<Value,RuntimeError>{self.call(Request::ReadAttachment{id:id.0.clone(),path:path.into(),offset}).await}
    async fn shutdown(&self) {}
    async fn upload_attachment(&self,id:&str,name:&str,data:&str)->Result<String,RuntimeError>{self.call(Request::Upload{upload_id:id.into(),file_name:name.into(),data:data.into()}).await}
    async fn workspace_search(&self,id:&ChatId,checkout:&str,kind:SearchKind)->Result<mpsc::Receiver<Value>,RuntimeError>{self.watch(Request::Search{id:id.0.clone(),checkout:checkout.into(),kind}).await}
    async fn list_harnesses(&self)->Result<Value,RuntimeError>{self.call(Request::Harnesses).await}
    async fn list_models(&self,harness:&str)->Result<Value,RuntimeError>{self.call(Request::Models{harness:harness.into()}).await}
    async fn interrupted_runs(&self)->Result<Vec<mast_proto::InterruptedRun>,RuntimeError>{self.call(Request::Interrupted).await}
    async fn resume_interrupted_run(&self,id:&ChatId)->Result<bool,RuntimeError>{self.call(Request::Resume{id:id.0.clone()}).await}
    async fn dismiss_interrupted_run(&self,id:&ChatId)->Result<(),RuntimeError>{self.call(Request::Dismiss{id:id.0.clone()}).await}
    async fn retry_errored_turn(&self,id:&ChatId,entry:&str)->Result<bool,RuntimeError>{self.call(Request::Retry{id:id.0.clone(),entry:entry.into()}).await}
    async fn watch_queue(&self,id:&ChatId)->Result<mpsc::Receiver<Value>,RuntimeError>{self.watch(Request::WatchQueue{id:id.0.clone()}).await}
    async fn queue_action(&self,id:&ChatId,action:QueueAction)->Result<Value,RuntimeError>{self.call(Request::Queue{id:id.0.clone(),action}).await}
    async fn queue_message_with_id(&self,id:&ChatId,message_id:&str,text:&str)->Result<(),RuntimeError>{self.call(Request::QueueMessageWithId{id:id.0.clone(),message_id:message_id.into(),text:text.into()}).await}
    async fn send_message(&self,id:&ChatId,operation:&str,request:RunRequest,message:String)->Result<SendOutcome,RuntimeError>{self.call(Request::Send{id:id.0.clone(),operation:operation.into(),request,message}).await}
    async fn create_chat(&self,id:&ChatId,cwd:PathBuf,config:Option<ChatConfig>)->Result<(),RuntimeError>{self.call(Request::Create{id:id.0.clone(),cwd,config}).await}
    async fn command(&self,id:&ChatId,operation:&str,command:SessionCommandPayload)->Result<String,RuntimeError>{self.call(Request::Command{id:id.0.clone(),operation:operation.into(),command}).await}
    async fn command_status(&self,id:&ChatId,command:&str)->Result<CommandStatus,RuntimeError>{self.call(Request::CommandStatus{id:id.0.clone(),command:command.into()}).await}
    async fn watch_command_status(&self,id:&ChatId,command:&str)->Result<mpsc::Receiver<Result<CommandStatus,RuntimeError>>,RuntimeError>{self.watch_results(Request::WatchCommandStatus{id:id.0.clone(),command:command.into()}).await}
    async fn watch_chats(&self)->Result<mpsc::Receiver<Vec<Chat>>,RuntimeError>{self.watch(Request::WatchChats).await}
    async fn watch_sessions(&self)->Result<mpsc::Receiver<Vec<Session>>,RuntimeError>{self.watch(Request::WatchSessions).await}
    async fn session(&self,id:&ChatId)->Result<Option<Session>,RuntimeError>{self.call(Request::Session{id:id.0.clone()}).await}
    async fn last_completed_turn(&self,id:&ChatId)->Result<Option<String>,RuntimeError>{self.call(Request::LastCompleted{id:id.0.clone()}).await}
    async fn watch_transcript(&self,id:&ChatId)->Result<mpsc::Receiver<Value>,RuntimeError>{self.watch(Request::WatchTranscript{id:id.0.clone()}).await}
    async fn watch_events(&self,id:&ChatId,after:u64)->Result<mpsc::Receiver<Result<RuntimeEvent,RuntimeError>>,RuntimeError>{self.watch_results(Request::WatchEvents{id:id.0.clone(),after}).await}
}

/// Render a launchd job without touching the user's launchd domain. A packager
/// may install this definition; the shell also starts the host directly on demand.
pub fn launch_agent_plist(executable:&Path,profile:&Path,path:&str)->Result<String,RuntimeError> {
    fn xml(value:&str)->String {value.replace('&',"&amp;").replace('<',"&lt;").replace('>',"&gt;").replace('"',"&quot;").replace('\'',"&apos;")}
    let exe=executable.to_str().ok_or_else(||error("Engine executable path is not UTF-8"))?;
    let profile=profile.to_str().ok_or_else(||error("Engine profile path is not UTF-8"))?;
    Ok(format!("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n<plist version=\"1.0\"><dict><key>Label</key><string>computer.mikey.mast.next.engine</string><key>ProgramArguments</key><array><string>{}</string><string>--next-engine-host</string><string>{}</string></array><key>EnvironmentVariables</key><dict><key>PATH</key><string>{}</string></dict><key>RunAtLoad</key><true/><key>KeepAlive</key><false/></dict></plist>\n",xml(exe),xml(profile),xml(path)))
}

/// Test teardown for a host whose profile is inside this process's temp root.
#[cfg(debug_assertions)]
pub fn stop_temporary_host_for_test(profile:&Path)->Result<(),RuntimeError> {
    let temporary=std::env::temp_dir().canonicalize()?;
    if !profile.canonicalize()?.starts_with(temporary) {return Err(error("Test host is outside the temporary directory"))}
    if let Some(pid)=mast_engine::InstanceLock::holder(&profile.join("runtime")) {
        let pid=pid.parse::<libc::pid_t>().map_err(error)?;
        if pid<=1 || pid==std::process::id() as libc::pid_t {return Err(error("Invalid test host process"))}
        if unsafe {libc::kill(pid,libc::SIGTERM)}!=0 {return Err(std::io::Error::last_os_error().into())}
    }
    Ok(())
}
#[cfg(debug_assertions)]
pub fn temporary_host_is_running(profile:&Path)->bool {mast_engine::InstanceLock::holder(&profile.join("runtime")).is_some()}

#[cfg(test)]
mod tests {
    use super::*;
    #[derive(Default)]
    struct QueueRuntime {messages:Mutex<std::collections::HashMap<(String,String),String>>,calls:AtomicU64}
    #[async_trait]
    impl Runtime for QueueRuntime {
        async fn shutdown(&self) {}
        async fn queue_message_with_id(&self,id:&ChatId,message_id:&str,text:&str)->Result<(),RuntimeError> {
            self.calls.fetch_add(1,Ordering::SeqCst);
            self.messages.lock().unwrap().entry((id.0.clone(),message_id.into())).or_insert_with(||text.into());Ok(())
        }
        async fn send_message(&self,_:&ChatId,_:&str,_:RunRequest,_:String)->Result<SendOutcome,RuntimeError>{unreachable!()}
        async fn create_chat(&self,_:&ChatId,_:PathBuf,_:Option<ChatConfig>)->Result<(),RuntimeError>{unreachable!()}
        async fn command(&self,_:&ChatId,_:&str,_:SessionCommandPayload)->Result<String,RuntimeError>{unreachable!()}
        async fn watch_chats(&self)->Result<mpsc::Receiver<Vec<Chat>>,RuntimeError>{unreachable!()}
        async fn watch_sessions(&self)->Result<mpsc::Receiver<Vec<Session>>,RuntimeError>{unreachable!()}
        async fn watch_transcript(&self,_:&ChatId)->Result<mpsc::Receiver<Value>,RuntimeError>{unreachable!()}
        async fn watch_events(&self,_:&ChatId,_:u64)->Result<mpsc::Receiver<Result<RuntimeEvent,RuntimeError>>,RuntimeError>{unreachable!()}
    }
    #[tokio::test]
    async fn repeated_queue_message_id_survives_proxy_reconnect() {
        let directory=tempfile::tempdir().unwrap();let socket=directory.path().join("engine.sock");
        let listener=UnixListener::bind(&socket).unwrap();let runtime=Arc::new(QueueRuntime::default());
        let host=Arc::new(Host {runtime:runtime.clone(),quiescence_runtime:None,revision:"test".into(),gate:RwLock::new(()),draining:AtomicBool::new(false),leases:Mutex::new(HashSet::new()),stop:Notify::new()});
        let server=tokio::spawn(async move {for _ in 0..2 {let (stream,_)=listener.accept().await.unwrap();handle(stream,host.clone()).await.unwrap();}});
        let id=ChatId("chat-a".into());
        for _ in 0..2 {
            let proxy=ProcessRuntime {socket:socket.clone(),lease_id:"test-client".into(),lease:None};
            proxy.queue_message_with_id(&id,"message-a","queued text").await.unwrap();
        }
        server.await.unwrap();assert_eq!(runtime.calls.load(Ordering::SeqCst),2);
        let messages=runtime.messages.lock().unwrap();assert_eq!(messages.len(),1);assert_eq!(messages.get(&(id.0,"message-a".into())).unwrap(),"queued text");
    }
    #[tokio::test]
    async fn embedded_queue_id_survives_proxy_reconnect_after_promotion() {
        let directory=tempfile::tempdir().unwrap();
        let root=directory.path().canonicalize().unwrap();
        let reservation=std::net::TcpListener::bind(("127.0.0.1",0)).unwrap();
        let port=reservation.local_addr().unwrap().port();drop(reservation);
        let runtime=Arc::new(EmbeddedRuntime::start_fixture(root.join("profile"),port).await.unwrap());
        let socket=root.join("engine.sock");let listener=UnixListener::bind(&socket).unwrap();
        let host=Arc::new(Host {runtime:runtime.clone(),quiescence_runtime:Some(runtime.clone()),revision:"test".into(),gate:RwLock::new(()),draining:AtomicBool::new(false),leases:Mutex::new(HashSet::new()),stop:Notify::new()});
        let server=tokio::spawn(async move {loop {let (stream,_)=listener.accept().await.unwrap();let host=host.clone();tokio::spawn(async move {handle(stream,host).await.unwrap();});}});
        let id=ChatId("proxy-chat".into());
        let proxy=ProcessRuntime {socket:socket.clone(),lease_id:"first".into(),lease:None};
        proxy.create_chat(&id,root.clone(),None).await.unwrap();
        proxy.queue_message_with_id(&id,"stable-message","Plan update").await.unwrap();
        tokio::time::timeout(Duration::from_secs(15),async {
            loop {if proxy.session(&id).await.unwrap().is_some_and(|session|session.last_completed_turn.is_some()){break} tokio::time::sleep(Duration::from_millis(20)).await;}
        }).await.unwrap();
        drop(proxy);
        let proxy=ProcessRuntime {socket,lease_id:"second".into(),lease:None};
        proxy.queue_message_with_id(&id,"stable-message","Plan update").await.unwrap();
        let mut transcript=proxy.watch_transcript(&id).await.unwrap();
        let frame:mast_doc::TranscriptUpdate=serde_json::from_value(transcript.recv().await.unwrap()).unwrap();
        let mut entries=Vec::new();mast_doc::apply_transcript_frame(&mut entries,frame.frame).unwrap();
        assert_eq!(entries.iter().filter(|entry|entry.id=="stable-message").count(),1);
        let mut queue=proxy.watch_queue(&id).await.unwrap();
        let frame=queue.recv().await.unwrap();
        assert!(frame["items"].as_array().unwrap().iter().all(|item|item["id"]!="stable-message"));
        drop(proxy);runtime.shutdown().await;server.abort();
    }
    #[test]
    fn launch_agent_definition_is_written_only_to_the_supplied_temporary_path() {
        let dir=tempfile::tempdir().unwrap();let path=dir.path().join("engine.plist");
        let plist=launch_agent_plist(Path::new("/example/engine&app"),Path::new("/example/profile"),"/bin:/usr/bin").unwrap();
        std::fs::write(&path,&plist).unwrap();let contents=std::fs::read_to_string(path).unwrap();
        assert!(contents.contains("engine&amp;app"));assert!(contents.contains("--next-engine-host"));assert!(contents.contains("<false/>"));
    }
}
