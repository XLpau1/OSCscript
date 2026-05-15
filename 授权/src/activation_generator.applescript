(*
	OSCscript 激活码/授权码生成器 v2.0
	支持：ENC激活码、APP Basic授权、APP Pro授权
*)

property defaultClientFolder : "/Users/xlpaul/Documents/osc客户"
property settingsFile : "/Users/xlpaul/Library/Application Support/OSCscript/activation_settings.plist"
property defaultKeyPath : "/Users/xlpaul/Documents/osc客户/授权/Key/private_key.pem"
property nodePath : "/usr/local/bin/node"

on run
	do shell script "mkdir -p /Users/xlpaul/Library/Application\\ Support/OSCscript"
	
	-- 1. 选择客户文件夹（记忆上次位置）
	set lastFolder to readLastFolder()
	if lastFolder is "" or not folderExists(lastFolder) then
		set lastFolder to defaultClientFolder
	end if
	
	set clientFolder to choose folder with prompt "请选择客户文件夹（可新建）:" default location alias POSIX file lastFolder
	set clientFolderPath to POSIX path of clientFolder
	writeLastFolder(clientFolderPath)
	
	-- 2. 选择生成类型
	set typeList to {"⭐ ENC激活码", "❤️ APP Basic授权", "💎 APP Pro授权"}
	set typeChoice to choose from list typeList with prompt "请选择生成类型:" OK button name "下一步" cancel button name "取消"
	if typeChoice is false then return
	set typeChoice to item 1 of typeChoice
	
	if typeChoice is "⭐ ENC激活码" then
		handleENCActivation(clientFolderPath)
	else if typeChoice is "❤️ APP Basic授权" then
		handleAPPAuthorization(clientFolderPath, "basic")
	else
		handleAPPAuthorization(clientFolderPath, "pro")
	end if
end run

-- ENC激活码生成
on handleENCActivation(clientFolderPath)
	-- 导入激活信息文件
	set importData to importActivationInfo()
	if importData is {} then
		display dialog "导入失败或已取消" buttons {"确定"} with title "错误"
		return
	end if
	
	set fingerprint to item 1 of importData
	set encId to item 2 of importData
	set systemInfo to ""
	if (count of importData) > 2 then
		set systemInfo to item 3 of importData
	end if
	
	-- 验证数据完整性
	if fingerprint is "" or encId is "" then
		display dialog "激活信息不完整！" & return & "指纹: " & fingerprint & return & "ENC ID: " & encId buttons {"确定"} with title "错误"
		return
	end if
	
	-- 生成激活码
	set activationCode to generateActivationCode("enc", encId, fingerprint, "")
	
	if activationCode is "" then
		display dialog "激活码生成失败！" buttons {"确定"} with title "错误"
		return
	end if
	
	-- 显示结果
	set resultMsg to "⭐ ENC激活码生成成功！" & return & return
	set resultMsg to resultMsg & "━━━━━━━━━━━━━━━━━━━━━━━━━━" & return
	set resultMsg to resultMsg & activationCode & return
	set resultMsg to resultMsg & "━━━━━━━━━━━━━━━━━━━━━━━━━━" & return & return
	set resultMsg to resultMsg & "机器指纹: " & fingerprint & return
	set resultMsg to resultMsg & "ENC ID: " & encId & return & return
	set resultMsg to resultMsg & "✅ 激活码已自动复制到剪贴板！"
	
	set the clipboard to activationCode
	display dialog resultMsg buttons {"确定"} default button 1 with title "生成完成"
	
	-- 追加记录
	appendRecord(clientFolderPath, "enc", fingerprint, encId, "", activationCode, systemInfo)
	
	-- 打开客户文件夹
	do shell script "open " & quoted form of clientFolderPath
end handleENCActivation

-- APP授权码生成
on handleAPPAuthorization(clientFolderPath, authType)
	set displayType to "Basic"
	if authType is "pro" then
		set displayType to "Pro"
	end if
	
	-- 获取机器指纹
	set fingerprint to ""
	set systemInfo to ""
	
	set importBtn to button returned of (display dialog "💻 请选择指纹来源:" & return & return & "1. 从文件导入" & return & "2. 手动输入" buttons {"取消", "手动输入", "从文件导入"} default button 3 with title "获取指纹")
	
	if importBtn is "从文件导入" then
		set importResult to importFingerprintOnly()
		if importResult is {""} then
			display dialog "导入失败！" buttons {"确定"} with title "错误"
			return
		end if
		set fingerprint to item 1 of importResult
		if (count of importResult) > 1 then
			set systemInfo to item 2 of importResult
		end if
	else if importBtn is "手动输入" then
		set fingerprint to text returned of (display dialog "请输入客户机器指纹:" default answer "" buttons {"取消", "确定"} default button 2 with title "输入指纹")
		if fingerprint is "" then
			display dialog "指纹不能为空！" buttons {"确定"} with title "错误"
			return
		end if
	else
		return
	end if
	
	-- 生成授权码
	set activationCode to generateActivationCode("app", "", fingerprint, authType)
	
	if activationCode is "" then
		display dialog "授权码生成失败！" buttons {"确定"} with title "错误"
		return
	end if
	
	-- 显示结果
	set resultMsg to "❤️ APP " & displayType & "授权码生成成功！" & return & return
	set resultMsg to resultMsg & "━━━━━━━━━━━━━━━━━━━━━━━━━━" & return
	set resultMsg to resultMsg & activationCode & return
	set resultMsg to resultMsg & "━━━━━━━━━━━━━━━━━━━━━━━━━━" & return & return
	set resultMsg to resultMsg & "机器指纹: " & fingerprint & return & return
	set resultMsg to resultMsg & "✅ 授权码已自动复制到剪贴板！"
	
	set the clipboard to activationCode
	display dialog resultMsg buttons {"确定"} default button 1 with title "生成完成"
	
	-- 追加记录
	set icon to "❤️"
	if authType is "pro" then
		set icon to "💎"
	end if
	appendRecord(clientFolderPath, icon, fingerprint, "", authType, activationCode, systemInfo)
	
	-- 打开客户文件夹
	do shell script "open " & quoted form of clientFolderPath
end handleAPPAuthorization

-- 导入激活信息文件（ENC激活用）
on importActivationInfo()
	set fingerprint to ""
	set encId to ""
	set systemInfo to ""
	
	try
		set infoFile to choose file with prompt "请选择激活信息文件(.osc):" default location (path to desktop)
		set infoFilePath to POSIX path of infoFile
		
		set tmpDir to do shell script "mktemp -d"
		set pathFile to tmpDir & "/path.txt"
		set fpFile to tmpDir & "/fp.txt"
		set idFile to tmpDir & "/id.txt"
		set sysFile to tmpDir & "/sys.txt"
		
		do shell script "cat > " & pathFile & " << 'ENDFILE'
" & infoFilePath & "
ENDFILE"
		
		set readScript to "
const fs=require('fs');
const crypto=require('crypto');
const pkPath='/Users/xlpaul/Documents/osc客户/授权/Key/private_key.pem';
const filePath=fs.readFileSync('" & pathFile & "','utf8').trim();
try{
	const raw=fs.readFileSync(filePath,'utf8');
	let data=JSON.parse(raw);
	if(data.info&&data.encrypted){try{data=JSON.parse(data.info);}catch(e){}}
	if(data.encryptedKey&&data.ciphertext&&pkPath){
		try{
		const pk=fs.readFileSync(pkPath,'utf8');
		const aesKey=crypto.privateDecrypt({key:pk,padding:crypto.constants.RSA_PKCS1_OAEP_PADDING},Buffer.from(data.encryptedKey,'base64'));
		const iv=Buffer.from(data.iv,'hex');
		const at=Buffer.from(data.authTag,'hex');
		const d=crypto.createDecipheriv('aes-256-gcm',aesKey,iv);
		d.setAuthTag(at);
		let r=d.update(data.ciphertext,'hex','utf8');r+=d.final('utf8');
		data=JSON.parse(r);
		}catch(e){
			const msg=e.message||String(e);
			if(msg.includes('oaep')||msg.includes('decoding error')||msg.includes('02000079'))throw new Error('RSA解密失败：密钥不匹配\\n\\n该文件是由旧版本OSCscript导出的（使用了不同的加密密钥）。\\n请在新版本中重新导出，然后再次解密。');
			throw e;
		}
	}
	if(data.ciphertext&&data.iv&&data.authTag&&!data.key){
		try{
		const FIXED_AES_KEY=Buffer.from('XLpaulKeyForOSC_2026_32bytesHero');
		const CONFIG_SALT='OSCscript_ConfigSalt_2026';
		const key=crypto.scryptSync(FIXED_AES_KEY.toString('hex'),CONFIG_SALT,32,{N:16384,r:8,p:1});
		const iv=Buffer.from(data.iv,'hex');
		const at=Buffer.from(data.authTag,'hex');
		const d=crypto.createDecipheriv('aes-256-gcm',key,iv);
		d.setAuthTag(at);
		let r=d.update(data.ciphertext,'hex','utf8');r+=d.final('utf8');
		data=JSON.parse(r);
		}catch(e){}
	}
	if(!data.fingerprint&&!data.system&&data.data&&data.key&&data.iv&&data.authTag){
		try{
		const pk=fs.readFileSync(pkPath,'utf8');
		const k=crypto.privateDecrypt(pk,Buffer.from(data.key,'base64'));
		const iv=Buffer.from(data.iv,'base64');
		const at=Buffer.from(data.authTag,'base64');
		const d=crypto.createDecipheriv('aes-256-gcm',k,iv);
		d.setAuthTag(at);
		let r=d.update(data.data,'base64','utf8');r+=d.final('utf8');
		data=JSON.parse(r);
		}catch(e){
			const msg=e.message||String(e);
			if(msg.includes('oaep')||msg.includes('decoding error')||msg.includes('02000079'))throw new Error('RSA解密失败：密钥不匹配\\n\\n该文件是由旧版本OSCscript导出的（使用了不同的加密密钥）。\\n请在新版本中重新导出，然后再次解密。');
			throw e;
		}
	}
	let fp='',id='',sys='';
	if(data.system){
		fp=data.system.fingerprint||'';
		const machineModel=data.system.machineModel||'';
		const cpuType=data.system.cpuType||'';
		const totalMemory=data.system.totalMemory||'';
		const diskSize=data.system.diskSize||'';
		const systemVersion=data.system.systemVersion||'';
		const serialNumber=data.system.serialNumber||'';
		const machineId=data.system.machineId||'';
		sys='型号: '+machineModel+'\\n芯片: '+cpuType+'\\n内存: '+totalMemory+'\\n硬盘: '+diskSize+'\\n系统: '+systemVersion+'\\n序列号: '+serialNumber+'\\nMachineID: '+machineId+'\\n指纹: '+fp;
	}
	if(!fp&&data.fingerprint)fp=data.fingerprint;
	if(data.enc)id=data.enc.encId||'';
	if(!id&&data.encId)id=data.encId;
	if(!fp)fp='__NO_FP__';
	if(!id)id='__NO_ID__';
	fs.writeFileSync('" & fpFile & "',fp);
	fs.writeFileSync('" & idFile & "',id);
	fs.writeFileSync('" & sysFile & "',sys);
}catch(e){
	fs.writeFileSync('" & fpFile & "','__ERROR__:'+e.message);
	fs.writeFileSync('" & idFile & "','');
	fs.writeFileSync('" & sysFile & "','');
}"
		
		set scriptFile to tmpDir & "/read.js"
		do shell script "cat > " & quoted form of scriptFile & " << 'ENDSCRIPT'
" & readScript & "
ENDSCRIPT"
		do shell script "export PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin && " & nodePath & " " & quoted form of scriptFile
		
		set fingerprint to do shell script "cat " & fpFile
		set encId to do shell script "cat " & idFile
		set systemInfo to do shell script "cat " & sysFile
		do shell script "rm -rf " & quoted form of tmpDir
		
		if fingerprint starts with "__ERROR__" then
			set errDetail to text 10 thru -1 of fingerprint
			display dialog "文件解密失败: " & errDetail & return & return & "文件可能不是有效的 .osc 或 .enc 格式" buttons {"确定"} with title "解密错误"
			return {}
		end if
		
		if fingerprint is "__NO_FP__" then
			display dialog "导入成功！" & return & "指纹: 未找到" & return & "ENC ID: " & encId & return & return & "未找到指纹，无法生成激活码。" & return & "请使用新版ENC生成器（含指纹）重新生成。" buttons {"确定"} with title "无指纹"
			return {}
		end if
		
		if fingerprint is "" or encId is "" then
			display dialog "激活信息不完整！" & return & "指纹: " & fingerprint & return & "ENC ID: " & encId buttons {"确定"} with title "错误"
			return {}
		end if
		
		display dialog "导入成功！" & return & "指纹: " & fingerprint & return & "ENC ID: " & encId buttons {"确定"} default button 1
		
	on error errMsg
		display dialog "导入出错: " & errMsg buttons {"确定"} with title "错误"
		return {}
	end try
	
	return {fingerprint, encId, systemInfo}
end importActivationInfo

-- 只导入指纹（APP授权用）
on importFingerprintOnly()
	set fingerprint to ""
	set systemInfo to ""
	
	try
		set infoFile to choose file with prompt "请选择授权信息文件(.osc):" default location (path to desktop)
		set infoFilePath to POSIX path of infoFile
		
		set tmpDir to do shell script "mktemp -d"
		set pathFile to tmpDir & "/path.txt"
		set fpFile to tmpDir & "/fp.txt"
		set sysFile to tmpDir & "/sys.txt"
		
		do shell script "cat > " & pathFile & " << 'ENDFILE'
" & infoFilePath & "
ENDFILE"
		
		set readScript to "
const fs=require('fs');
const crypto=require('crypto');
const pkPath='/Users/xlpaul/Documents/osc客户/授权/Key/private_key.pem';
const filePath=fs.readFileSync('" & pathFile & "','utf8').trim();
try{
	const raw=fs.readFileSync(filePath,'utf8');
	let data=JSON.parse(raw);
	if(data.info&&data.encrypted){try{data=JSON.parse(data.info);}catch(e){}}
	if(data.encryptedKey&&data.ciphertext&&pkPath){
		try{
		const pk=fs.readFileSync(pkPath,'utf8');
		const aesKey=crypto.privateDecrypt({key:pk,padding:crypto.constants.RSA_PKCS1_OAEP_PADDING},Buffer.from(data.encryptedKey,'base64'));
		const iv=Buffer.from(data.iv,'hex');
		const at=Buffer.from(data.authTag,'hex');
		const d=crypto.createDecipheriv('aes-256-gcm',aesKey,iv);
		d.setAuthTag(at);
		let r=d.update(data.ciphertext,'hex','utf8');r+=d.final('utf8');
		data=JSON.parse(r);
		}catch(e){
			const msg=e.message||String(e);
			if(msg.includes('oaep')||msg.includes('decoding error')||msg.includes('02000079'))throw new Error('RSA解密失败：密钥不匹配\\n\\n该文件是由旧版本OSCscript导出的（使用了不同的加密密钥）。\\n请在新版本中重新导出，然后再次解密。');
			throw e;
		}
	}
	if(data.ciphertext&&data.iv&&data.authTag&&!data.key){
		try{
		const FIXED_AES_KEY=Buffer.from('XLpaulKeyForOSC_2026_32bytesHero');
		const CONFIG_SALT='OSCscript_ConfigSalt_2026';
		const key=crypto.scryptSync(FIXED_AES_KEY.toString('hex'),CONFIG_SALT,32,{N:16384,r:8,p:1});
		const iv=Buffer.from(data.iv,'hex');
		const at=Buffer.from(data.authTag,'hex');
		const d=crypto.createDecipheriv('aes-256-gcm',key,iv);
		d.setAuthTag(at);
		let r=d.update(data.ciphertext,'hex','utf8');r+=d.final('utf8');
		data=JSON.parse(r);
		}catch(e){}
	}
	if(!data.fingerprint&&!data.system&&data.data&&data.key&&data.iv&&data.authTag){
		try{
		const pk=fs.readFileSync(pkPath,'utf8');
		const k=crypto.privateDecrypt(pk,Buffer.from(data.key,'base64'));
		const iv=Buffer.from(data.iv,'base64');
		const at=Buffer.from(data.authTag,'base64');
		const d=crypto.createDecipheriv('aes-256-gcm',k,iv);
		d.setAuthTag(at);
		let r=d.update(data.data,'base64','utf8');r+=d.final('utf8');
		data=JSON.parse(r);
		}catch(e){
			const msg=e.message||String(e);
			if(msg.includes('oaep')||msg.includes('decoding error')||msg.includes('02000079'))throw new Error('RSA解密失败：密钥不匹配\\n\\n该文件是由旧版本OSCscript导出的（使用了不同的加密密钥）。\\n请在新版本中重新导出，然后再次解密。');
			throw e;
		}
	}
	let fp='',sys='';
	if(data.system){
		fp=data.system.fingerprint||'';
		const machineModel=data.system.machineModel||'';
		const cpuType=data.system.cpuType||'';
		const totalMemory=data.system.totalMemory||'';
		const diskSize=data.system.diskSize||'';
		const systemVersion=data.system.systemVersion||'';
		const serialNumber=data.system.serialNumber||'';
		const machineId=data.system.machineId||'';
		sys='型号: '+machineModel+'\\n芯片: '+cpuType+'\\n内存: '+totalMemory+'\\n硬盘: '+diskSize+'\\n系统: '+systemVersion+'\\n序列号: '+serialNumber+'\\nMachineID: '+machineId+'\\n指纹: '+fp;
	}
	if(!fp&&data.fingerprint)fp=data.fingerprint;
	if(!fp)fp='__NO_FP__';
	fs.writeFileSync('" & fpFile & "',fp);
	fs.writeFileSync('" & sysFile & "',sys);
}catch(e){
	fs.writeFileSync('" & fpFile & "','__ERROR__:'+e.message);
	fs.writeFileSync('" & sysFile & "','');
}"
		
		set scriptFile to tmpDir & "/read.js"
		do shell script "cat > " & quoted form of scriptFile & " << 'ENDSCRIPT'
" & readScript & "
ENDSCRIPT"
		do shell script "export PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin && " & nodePath & " " & quoted form of scriptFile
		
		set fingerprint to do shell script "cat " & fpFile
		set systemInfo to do shell script "cat " & sysFile
		do shell script "rm -rf " & quoted form of tmpDir
		
		if fingerprint starts with "__ERROR__" then
			set errDetail to text 10 thru -1 of fingerprint
			display dialog "文件解密失败: " & errDetail & return & return & "文件可能不是有效的 .osc 或 .enc 格式" buttons {"确定"} with title "解密错误"
			return {""}
		end if
		
		if fingerprint is "__NO_FP__" then
			display dialog "文件已解密，但未找到指纹信息。" & return & return & "可能原因:" & return & "• 旧版 .enc 文件（未含指纹）" & return & "• 非授权类型的文件" & return & return & "请确认文件类型，或使用新版 ENC 生成器重新生成" buttons {"确定"} with title "无指纹"
			return {""}
		end if
		
		if fingerprint is "" then
			display dialog "文件中未找到指纹信息" buttons {"确定"} with title "提示"
			return {""}
		end if
		
		display dialog "导入成功！指纹: " & fingerprint buttons {"确定"} default button 1
		
	on error errMsg
		display dialog "导入出错: " & errMsg buttons {"确定"} with title "错误"
		return {""}
	end try
	
	return {fingerprint, systemInfo}
end importFingerprintOnly

-- 生成激活码/授权码
on generateActivationCode(codeType, encId, fingerprint, authType)
	set tmpDir to do shell script "mktemp -d"
	set typeFile to tmpDir & "/type.txt"
	set idFile to tmpDir & "/id.txt"
	set fpFile to tmpDir & "/fp.txt"
	set authFile to tmpDir & "/auth.txt"
	set codeFile to tmpDir & "/code.txt"
	
	do shell script "echo " & quoted form of codeType & " > " & typeFile
	do shell script "echo " & quoted form of encId & " > " & idFile
	do shell script "echo " & quoted form of fingerprint & " > " & fpFile
	do shell script "echo " & quoted form of authType & " > " & authFile
	
	set genScript to "
const fs=require('fs');
const crypto=require('crypto');
const pk=fs.readFileSync('/Users/xlpaul/Documents/osc客户/授权/Key/private_key.pem','utf8');
const codeType=fs.readFileSync('" & typeFile & "','utf8').trim();
const encId=fs.readFileSync('" & idFile & "','utf8').trim();
const fp=fs.readFileSync('" & fpFile & "','utf8').trim();
const authType=fs.readFileSync('" & authFile & "','utf8').trim();
const ts=Date.now();

let payload, jsonData;
if(codeType==='enc'){
	const idHash=crypto.createHash('md5').update(encId).digest().slice(0,4);
	const fpHash=crypto.createHash('md5').update(fp).digest().slice(0,4);
	const tsBuf=Buffer.alloc(4);
	tsBuf.writeUInt32BE(ts/1000);
	const data=Buffer.concat([idHash,fpHash,tsBuf]);
	jsonData={type:'enc',id:encId.slice(0,8),fp:fp.slice(0,16),ts:ts};
	payload=data;
}else{
	const fpHash=crypto.createHash('md5').update(fp).digest().slice(0,6);
	const typeByte=Buffer.from([authType==='pro'?1:0]);
	const tsBuf=Buffer.alloc(3);
	const ts32=Math.floor(ts/1000) & 0xFFFFFF;
	tsBuf.writeUIntBE(ts32,0,3);
	const data=Buffer.concat([fpHash,typeByte,tsBuf]);
	jsonData={type:'app',fp:fp.slice(0,16),at:authType,ts:ts};
	payload=data;
}

const sign=crypto.createSign('SHA256');
sign.update(payload);
sign.end();
const sig=sign.sign(pk,'base64url');
const combined={d:jsonData,s:sig};
const raw=Buffer.from(JSON.stringify(combined),'utf8');
const b64=raw.toString('base64url');
fs.writeFileSync('" & codeFile & "',b64);
console.log(b64);"
	
	set scriptFile to tmpDir & "/gen.js"
	do shell script "cat > " & quoted form of scriptFile & " << 'ENDSCRIPT'
" & genScript & "
ENDSCRIPT"
	do shell script "export PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin && " & nodePath & " " & quoted form of scriptFile
	set rawCode to do shell script "cat " & codeFile
	do shell script "rm -rf " & quoted form of tmpDir
	
	if rawCode is not "" then
		return formatShortCode(rawCode, codeType)
	else
		return ""
	end if
end generateActivationCode

-- 格式化激活码
on formatShortCode(rawCode, codeType)
	set prefix to "OSC"
	if codeType is "enc" then
		set prefix to "ENC"
	else if codeType is "app" then
		set prefix to "APP"
	end if
	
	set codeLen to length of rawCode
	if codeLen < 15 then return prefix & "-" & rawCode
	
	set groupSize to 5
	set formatted to prefix & "-"
	
	repeat with i from 1 to codeLen by groupSize
		if i > 1 then
			set formatted to formatted & "-"
		end if
		set endIndex to i + groupSize - 1
		if endIndex > codeLen then
			set endIndex to codeLen
		end if
		set formatted to formatted & text i thru endIndex of rawCode
	end repeat
	
	return formatted
end formatShortCode

-- 获取客户名称
on getClientName(folderPath)
	set delimiter to "/"
	set AppleScript's text item delimiters to delimiter
	set pathItems to text items of folderPath
	set AppleScript's text item delimiters to ""
	if (count of pathItems) > 1 then
		return item ((count of pathItems) - 1) of pathItems
	else
		return "客户"
	end if
end getClientName

-- 追加记录
on appendRecord(folderPath, codeType, fingerprint, encId, authType, code, systemInfo)
	set clientName to getClientName(folderPath)
	set recordFile to folderPath & clientName & ".txt"
	set currentTime to do shell script "date '+%Y/%m/%d %H:%M:%S'"
	
	set icon to "⭐"
	set typeText to "ENC激活记录"
	if codeType is "❤️" then
		set icon to "❤️"
		set typeText to "Basic授权记录"
	else if codeType is "💎" then
		set icon to "💎"
		set typeText to "Pro授权记录"
	else if codeType is "enc" then
		set icon to "⭐"
		set typeText to "ENC激活记录"
	end if
	
	set recordLine to return & "═══════════════════════════════════════════════════════════════════════" & return
	set recordLine to recordLine & "═══════════════════════════════════════════════════════════════════════" & return
	set recordLine to recordLine & icon & " " & typeText & return
	set recordLine to recordLine & "═══════════════════════════════════════════════════════════════════════" & return
	set recordLine to recordLine & "时间: " & currentTime & return
	set recordLine to recordLine & "指纹: " & fingerprint & return
	if encId is not "" then
		set recordLine to recordLine & "ENCID: " & encId & return
	end if
	if authType is not "" then
		set recordLine to recordLine & "类型: " & authType & return
	end if
	set recordLine to recordLine & "激活码: " & code & return
	set recordLine to recordLine & "═══════════════════════════════════════════════════════════════════════" & return
	
	try
		set fileRef to open for access POSIX file recordFile with write permission
		write recordLine as «class utf8» to fileRef starting at eof
		close access fileRef
	on error
		try
			close access POSIX file recordFile
		end try
		set fileRef to open for access POSIX file recordFile with write permission
		write recordLine as «class utf8» to fileRef starting at eof
		close access fileRef
	end try
	
	if systemInfo is not "" then
		updateSystemInfo(folderPath, clientName, systemInfo, currentTime)
	end if
end appendRecord

-- 更新电脑信息（放到文件顶部）
on updateSystemInfo(folderPath, clientName, systemInfo, currentTime)
	set recordFile to folderPath & clientName & ".txt"
	set systemInfoHash to do shell script "echo " & quoted form of systemInfo & " | md5"
	
	try
		set fileRef to open for access POSIX file recordFile
		set content to read fileRef as «class utf8»
		close access fileRef
		
		if content contains "🖥️  电脑信息" then
			set oldHashStart to offset of "🖥️  电脑信息" in content
			if oldHashStart > 0 then
				set hashStart to offset of "【哈希:" in content
				if hashStart > 0 then
					set hashEnd to offset of "】" in content
					if hashEnd > hashStart then
						set oldHash to text from (hashStart + 4) to (hashEnd - 1) of content
						if oldHash is systemInfoHash then
							return
						else
							logHardwareChange(recordFile, content, systemInfo, currentTime, oldHash)
							return
						end if
					end if
				end if
			end if
		end if
		
		set header to "═══════════════════════════════════════════════════════════════════════" & return
		set header to header & "🖥️  电脑信息【哈希:" & systemInfoHash & "】" & return
		set header to header & "═══════════════════════════════════════════════════════════════════════" & return
		set header to header & systemInfo & return
		set header to header & "═══════════════════════════════════════════════════════════════════════" & return & return
		
		set newContent to header & content
		
		set fileRef to open for access POSIX file recordFile with write permission
		write newContent as «class utf8» to fileRef
		close access fileRef
	on error
		try
			close access POSIX file recordFile
		end try
	end try
end updateSystemInfo

-- 记录硬件变动（插入到电脑信息下方）
on logHardwareChange(recordFile, content, systemInfo, currentTime, oldHash)
	set changeLine to "═══════════════════════════════════════════════════════════════════════" & return
	set changeLine to changeLine & "📝 硬件变动记录" & return
	set changeLine to changeLine & "═══════════════════════════════════════════════════════════════════════" & return
	set changeLine to changeLine & "变动时间: " & currentTime & return
	set changeLine to changeLine & "旧哈希: " & oldHash & return
	set changeLine to changeLine & "新信息: " & systemInfo & return
	set changeLine to changeLine & "═══════════════════════════════════════════════════════════════════════" & return & return
	
	try
		-- 找到电脑信息结束的位置，在那里插入硬件变更记录
		set sysInfoEnd to offset of "═══════════════════════════════════════════════════════════════════════" in content
		set afterSysInfo to text from (sysInfoEnd + 74) to end of content
		
		-- 更新电脑信息哈希
		set systemInfoHash to do shell script "echo " & quoted form of systemInfo & " | md5"
		set newSysInfoHeader to "═══════════════════════════════════════════════════════════════════════" & return
		set newSysInfoHeader to newSysInfoHeader & "🖥️  电脑信息【哈希:" & systemInfoHash & "】" & return
		set newSysInfoHeader to newSysInfoHeader & "═══════════════════════════════════════════════════════════════════════" & return
		set newSysInfoHeader to newSysInfoHeader & systemInfo & return
		set newSysInfoHeader to newSysInfoHeader & "═══════════════════════════════════════════════════════════════════════" & return & return
		
		-- 组装新内容：新电脑信息 + 硬件变更记录 + 旧的剩余内容
		set newContent to newSysInfoHeader & changeLine & afterSysInfo
		
		set fileRef to open for access POSIX file recordFile with write permission
		write newContent as «class utf8» to fileRef
		close access fileRef
	on error
		try
			close access POSIX file recordFile
		end try
	end try
end logHardwareChange

-- 读取上次文件夹
on readLastFolder()
	try
		set fileRef to open for access POSIX file settingsFile
		set content to read fileRef
		close access fileRef
		set startDelim to "<string>"
		set endDelim to "</string>"
		set startPos to offset of startDelim in content
		if startPos > 0 then
			set endPos to offset of endDelim in content
			if endPos > startPos then
				return text from (startPos + (length of startDelim)) to (endPos - 1) of content
			end if
		end if
	on error
		try
			close access POSIX file settingsFile
		end try
	end try
	return ""
end readLastFolder

-- 保存文件夹路径
on writeLastFolder(folderPath)
	set plistContent to "<?xml version=\"1.0\" encoding=\"UTF-8\"?>
<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">
<plist version=\"1.0\">
<dict>
	<key>lastClientFolder</key>
	<string>" & folderPath & "</string>
</dict>
</plist>"
	try
		set fileRef to open for access POSIX file settingsFile with write permission
		write plistContent to fileRef
		close access fileRef
	on error
		try
			close access POSIX file settingsFile
		end try
		set fileRef to open for access POSIX file settingsFile with write permission
		write plistContent to fileRef
		close access fileRef
	end try
end writeLastFolder

-- 检查文件夹是否存在
on folderExists(folderPath)
	try
		set f to POSIX file folderPath as alias
		return true
	on error
		return false
	end try
end folderExists
