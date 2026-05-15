-- OSCscript 信息文件解密工具 v2.1
-- 支持拖拽 .osc / .enc 文件及激活码进行解密查看

property defaultKeyPath : "/Users/xlpaul/Documents/osc客户/授权/Key/private_key.pem"
property defaultCustomerFolder : "/Users/xlpaul/Documents/osc客户"
property appName : "OSC信息解密工具 v2.1"

on run
	display dialog appName & return & return & "请拖拽文件到本窗口解密查看:" & return & "• .osc 导出文件（RSA加密）" & return & "• .enc 配置文件（scrypt加密）" & return & "• 激活码文本文件（base64编码）" buttons {"确定"} default button 1
end run

on open droppedItems
	repeat with anItem in droppedItems
		set itemPath to POSIX path of anItem
		
		try
			set tmpDir to do shell script "mktemp -d"
			set displayPath to tmpDir & "/display.txt"
			set typePath to tmpDir & "/type.txt"
			set rawPath to tmpDir & "/raw.json"
			
			set helperPath to "/Users/xlpaul/Documents/OSCscript/授权/decrypt-helper.js"
			
			do shell script "export PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin && node " & quoted form of helperPath & " " & quoted form of itemPath & " " & quoted form of defaultKeyPath & " " & quoted form of displayPath & " " & quoted form of typePath & " " & quoted form of rawPath
			
			set displayText to do shell script "cat " & quoted form of displayPath
			set contentType to do shell script "cat " & quoted form of typePath
			set rawJson to do shell script "cat " & quoted form of rawPath
			
			if rawJson is not "" then
				set the clipboard to rawJson
			end if
			
			if contentType is "error" or contentType is "" then
				display dialog "❌ 无法识别文件格式" & return & return & displayText buttons {"确定"} default button 1 with icon stop
			else if contentType is "log" then
				set dialogResult to display dialog "✅ 解密成功！" & return & return & displayText buttons {"取消", "保存为文件...", "确定"} default button "确定" with icon note
				set buttonReturned to the button returned of dialogResult
				
				if buttonReturned is "保存为文件..." then
					set saveFilePath to POSIX path of (choose file name with prompt "保存日志文件" default name ("oscscript_log_" & (do shell script "date +%Y%m%d_%H%M%S") & ".txt"))
					do shell script "cat " & quoted form of displayPath & " > " & quoted form of saveFilePath
					display dialog "✅ 日志已保存！" buttons {"确定"} default button 1 with icon note
				end if
			else
				set infoType to "信息"
				if contentType is "enc_config" then set infoType to "ENC配置"
				if contentType is "auth" then set infoType to "授权信息"
				if contentType is "activation" then set infoType to "激活码"
				if contentType is "auth_export" then set infoType to "授权导出"
				set dialogResult to display dialog "✅ " & infoType & "解密成功！" & return & return & "内容已复制到剪贴板！" & return & return & displayText buttons {"取消", "保存为文件...", "确定"} default button "确定" with icon note
				if button returned of dialogResult is "保存为文件..." then
					set saveFilePath to POSIX path of (choose file name with prompt "保存文件" default name "oscscript_info.txt")
					do shell script "cat " & quoted form of displayPath & " > " & quoted form of saveFilePath
					display dialog "✅ 文件已保存！" buttons {"确定"} default button 1 with icon note
				end if
			end if
			
			do shell script "rm -rf " & quoted form of tmpDir
			
		on error errMsg
			display dialog "❌ 解密失败：" & errMsg buttons {"确定"} default button 1 with icon stop
		end try
		
	end repeat
end open