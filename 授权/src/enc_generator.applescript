(*
	OSCscript ENC文件生成器 v2.0
*)

on run
	tell application "System Events" to set myPath to POSIX path of (path to me)
	set AppleScript's text item delimiters to "/"
	set myParentPath to (items 1 thru -2 of text items of myPath) as string
	set AppleScript's text item delimiters to ""
	set encOutputDir to myParentPath & "/enc"
	set defaultKeyPath to myParentPath & "/Key/private_key.pem"
	set nodePath to "/usr/local/bin/node"
	
	set editionList to {"Free版 (无需激活)", "Complete版 (需激活)", "预打包版 (含7天试用)"}
	set editionChoice to choose from list editionList with prompt "OSCscript ENC生成器 v2.0" & return & return & "请选择ENC版本类型:" OK button name "下一步" cancel button name "取消"
	
	if editionChoice is false then return
	set editionChoice to item 1 of editionChoice
	
	if editionChoice is "Free版 (无需激活)" then
		set edition to "free"
		set isPreBundled to "false"
		set trialIncluded to "false"
		set editionDisplay to "Free版"
	else if editionChoice is "Complete版 (需激活)" then
		set edition to "complete"
		set isPreBundled to "false"
		set trialIncluded to "false"
		set editionDisplay to "Complete版"
	else
		set edition to "complete"
		set isPreBundled to "true"
		set trialIncluded to "true"
		set editionDisplay to "预打包Complete版"
	end if
	
	set jsonPath to choose file with prompt "请选择JSON配置文件:" of type {"public.json"}
	set jsonPathPOSIX to POSIX path of jsonPath
	
	set configTitle to do shell script "basename " & quoted form of jsonPathPOSIX & " | sed 's/.json$//'"
	
	set titleInput to text returned of (display dialog "输入配置文件标题:" default answer configTitle buttons {"取消", "下一步"} default button 2 with title "ENC生成器")
	if titleInput is "" then set titleInput to configTitle
	
	set encId to do shell script "uuidgen | tr '[:upper:]' '[:lower:]'"
	set timestamp to do shell script "date +%Y%m%d%H%M%S"
	set safeTitle to do shell script "echo " & quoted form of titleInput & " | sed 's/[^a-zA-Z0-9]/_/g'"
	set outputName to safeTitle & "_" & timestamp & ".enc"
	set fullOutputPath to encOutputDir & "/" & outputName
	
	set confirmMsg to "ENC ID: " & encId & return & "标题: " & titleInput & return & "版本: " & editionDisplay & return & return & "输出: " & fullOutputPath
	set confirmResult to display dialog confirmMsg & return & return & "请输入机器指纹（可选，留空跳过）:" default answer "" buttons {"取消", "生成ENC"} default button 2 with title "确认生成"
	set confirmButton to button returned of confirmResult
	set fingerprint to text returned of confirmResult
	if confirmButton is "取消" then return
	
	set nodeScript to "/tmp/enc_gen_" & timestamp & ".js"
	set nodeCode to "const crypto=require('crypto'),fs=require('fs'),path=require('path');
const FIXED_AES_KEY=Buffer.from('XLpaulKeyForOSC_2026_32bytesHero');
const CONFIG_SALT='OSCscript_ConfigSalt_2026';
const k='" & defaultKeyPath & "';
const j='" & jsonPathPOSIX & "';
const o='" & fullOutputPath & "';
const t='" & titleInput & "';
const e='" & edition & "';
const pb=" & isPreBundled & ";
const ti=" & trialIncluded & ";
const id='" & encId & "';
const fp='" & fingerprint & "';
try{
const pk=fs.readFileSync(k,'utf8');
const jc=fs.readFileSync(j,'utf8');
const d=JSON.parse(jc);
d.title=t;d.edition=e;
if(fp !== '') d.fingerprint = fp;
const key=crypto.scryptSync(FIXED_AES_KEY.toString('hex'),CONFIG_SALT,32,{N:16384,r:8,p:1});
const iv=crypto.randomBytes(12);
const c=crypto.createCipheriv('aes-256-gcm',key,iv);
let en=c.update(JSON.stringify(d),'utf8','hex');
en+=c.final('hex');
const at=c.getAuthTag().toString('hex');
const ef={version:'1.0',algorithm:'aes-256-gcm',encId:id,title:t,edition:e,isPreBundled:pb,trialIncluded:ti,iv:iv.toString('hex'),authTag:at,ciphertext:en};
const s=crypto.createSign('SHA256');
s.update(JSON.stringify(ef));s.end();
ef.signature=s.sign(pk,'base64');
fs.mkdirSync(path.dirname(o),{recursive:true});
fs.writeFileSync(o,JSON.stringify(ef,null,2));
console.log('SUCCESS');
}catch(er){console.error('ERROR:'+er.message);process.exit(1);}"
	
	do shell script "mkdir -p " & quoted form of encOutputDir
	do shell script "cat > " & quoted form of nodeScript & " << 'NODESCRIPT'
" & nodeCode & "
NODESCRIPT"
	set nodeResult to do shell script "export PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin && " & nodePath & " " & quoted form of nodeScript
	do shell script "rm -f " & quoted form of nodeScript
	
	if nodeResult contains "SUCCESS" then
		set currentTime to do shell script "date '+%Y/%m/%d %H:%M:%S'"
		set recordLine to "★★★★★★★★★★★★★★★★★★★★" & return & "时间: " & currentTime & return & "★★★★★★★★★★★★★★★★★★★★" & return & "ENCID: " & encId & return & "标题: " & titleInput & return & "版本: " & editionDisplay & return & "输出: " & outputName & return & "═══════════════════════════════════════════════════════════════" & return & return
		try
			set recordFilePath to encOutputDir & "/enc_records.txt"
			if (do shell script "test -e " & quoted form of recordFilePath & " && echo yes || echo no") is "yes" then
				set existingContent to read recordFilePath as «class utf8»
				set combinedContent to recordLine & existingContent
				set rf to open for access recordFilePath with write permission
				set eof of rf to 0
				write combinedContent to rf as «class utf8»
				close access rf
			else
				set rf to open for access recordFilePath with write permission
				write recordLine to rf as «class utf8»
				close access rf
			end if
		on error
			try
				set rf to open for access (encOutputDir & "/enc_records.txt") with write permission
				write recordLine to rf as «class utf8»
				close access rf
			end try
		end try
		display dialog "生成成功！" & return & return & "ENC ID: " & encId & return & "版本: " & editionDisplay & return & "路径: " & fullOutputPath buttons {"确定"} with title "完成"
	else
		display dialog "生成失败！" & return & nodeResult buttons {"确定"} with title "错误"
	end if
end run
