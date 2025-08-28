import * as vscode from 'vscode';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export function activate(context: vscode.ExtensionContext) {
	console.log('Git Explorer extension is now active!');

	const commitFileCommand = vscode.commands.registerCommand('gitExplorer.commitFile', (uri) => {
		// 直接打开源代码控制面板
		vscode.commands.executeCommand('workbench.view.scm');
	});

	const addCommand = vscode.commands.registerCommand('gitExplorer.add', async (uri) => {
		// 检查是否提供了URI
		if (!uri) {
			vscode.window.showErrorMessage('No file or directory selected');
			return;
		}

		try {
			// 获取工作区根路径
			const workspaceRoot = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
			if (!workspaceRoot) {
				vscode.window.showErrorMessage('Unable to determine workspace root');
				return;
			}

			// 使用git命令检查文件是否已经被跟踪
			const { exec } = require('child_process');
			const path = require('path');

			// 构造相对于仓库根的路径
			const relativePath = path.relative(workspaceRoot, uri.fsPath);

			// 执行git ls-files命令检查文件是否已被跟踪
			exec(`cd "${workspaceRoot}" && git ls-files "${relativePath}"`, (error: any, stdout: string, stderr: string) => {
				if (error) {
					console.error(`Error executing git command: ${error}`);
					// 如果出错，可能是因为文件不在git仓库中，这正是我们要处理的情况
					performGitAdd(uri, workspaceRoot);
					return;
				}

				// 如果stdout为空，说明文件未被跟踪，可以执行add操作
				if (stdout.trim() === '') {
					performGitAdd(uri, workspaceRoot);
				} else {
					// 文件已经被跟踪，显示消息
					vscode.window.showInformationMessage(`File ${relativePath} is already tracked by git`);
				}
			});
		} catch (error) {
			vscode.window.showErrorMessage(`Error in add command: ${error}`);
		}
	});

	// 执行git add操作的辅助函数
	async function performGitAdd(uri: vscode.Uri, workspaceRoot: string) {
		try {
			const { exec } = require('child_process');
			const path = require('path');

			// 构造相对于仓库根的路径
			const relativePath = path.relative(workspaceRoot, uri.fsPath);
			const gitPath = relativePath || '.'; // 如果relativePath为空，使用当前目录

			// 执行git add命令
			exec(`cd "${workspaceRoot}" && git add "${gitPath}"`, (error: any, stdout: string, stderr: string) => {
				if (error) {
					console.error(`Error executing git add: ${error}`);
					vscode.window.showErrorMessage(`Failed to add ${relativePath} to git: ${error}`);
					return;
				}

				vscode.window.showInformationMessage(`Successfully added ${relativePath} to git`);
			});
		} catch (error) {
			vscode.window.showErrorMessage(`Error performing git add: ${error}`);
		}
	}

	// 封装exec函数为异步函数
	async function execAsync(command: string): Promise<{ stdout: string, stderr: string }> {
	  return new Promise((resolve, reject) => {
	    const { exec } = require('child_process');
	    exec(command, (error: any, stdout: string, stderr: string) => {
	      if (error) {
	        reject(error);
	      } else {
	        resolve({ stdout, stderr });
	      }
	    });
	  });
	}

	// 通用方法：显示指定修订版本与当前文件的差异
	async function showRevisionDiff(uri: vscode.Uri, revision: string, title: string) {
		try {
			// 获取工作区根路径
			const workspaceRoot = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
			if (!workspaceRoot) {
				vscode.window.showErrorMessage('Unable to determine workspace root');
				return;
			}

			// 构造相对于仓库根的路径
			const relativePath = path.relative(workspaceRoot, uri.fsPath);

			// 使用git show命令获取指定修订版本的文件内容
			const revisionContent = await execAsync(
				`cd "${workspaceRoot}" && git show ${revision}:"${relativePath}"`
			);

			// 创建临时文件来存储修订版本的内容
			const tempDir = os.tmpdir();
			const tempFilePath = path.join(tempDir, `git_revision_${revision}_${path.basename(uri.fsPath)}`);
			fs.writeFileSync(tempFilePath, revisionContent.stdout);

			// 创建临时文件的URI
			const tempFileUri = vscode.Uri.file(tempFilePath);

			// 使用vscode.diff命令比较当前文件和临时文件
			const diffEditor = await vscode.commands.executeCommand('vscode.diff', tempFileUri, uri, title) as vscode.TextEditor;

			// 监听diff编辑器的关闭事件，以便清理临时文件
			const disposable = vscode.window.onDidChangeVisibleTextEditors(editors => {
				// 检查临时文件的编辑器是否还可见
				const tempEditor = editors.find(editor => editor.document.uri.fsPath === tempFilePath);
				if (!tempEditor) {
					// 临时文件的编辑器不再可见，可以安全删除临时文件
					try {
						if (fs.existsSync(tempFilePath)) {
							fs.unlinkSync(tempFilePath);
						}
					} catch (err) {
						console.error(`Failed to delete temporary file: ${err}`);
					}
					// 清理事件监听器
					disposable.dispose();
				}
			});
		} catch (error) {
			console.error(`Error showing revision diff: ${error}`);
			vscode.window.showErrorMessage(`Failed to show revision diff: ${error}`);
		}
	}

	// 存储当前文件的装饰器类型，以便后续清除
	let currentDecorationTypes: vscode.TextEditorDecorationType[] = [];
	// 存储blame信息用于悬停时动态获取
	let blameInfoMap: Map<string, { commitId: string; author: string; timestamp: string; lineNumber: number }[]> = new Map();

	const annotateWithGitBlameCommand = vscode.commands.registerCommand('gitExplorer.annotateWithGitBlame', async (uri) => {
		if (!uri) {
			vscode.window.showErrorMessage('No file selected');
			return;
		}

		try {
			// 获取工作区根路径
			const workspaceRoot = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
			if (!workspaceRoot) {
				vscode.window.showErrorMessage('Unable to determine workspace root');
				return;
			}

			// 使用git blame命令获取文件每一行的修改人信息
			const { exec } = require('child_process');
			const path = require('path');

			// 构造相对于仓库根的路径
			const relativePath = path.relative(workspaceRoot, uri.fsPath);

			// 执行git blame命令
			const { stdout } = await execAsync(`cd "${workspaceRoot}" && git blame "${relativePath}"`);

			// 解析git blame输出
			const blameLines = stdout.split('\n');
			const blameInfo: { commitId: string; author: string; timestamp: string; lineNumber: number }[] = [];
			
			// 获取当前活动的文本编辑器
			const editor = vscode.window.activeTextEditor;
			if (!editor || editor.document.uri.fsPath !== uri.fsPath) {
				vscode.window.showErrorMessage('Please open the file in an editor');
				return;
			}

			// 清除之前的装饰器
			for (const decorationType of currentDecorationTypes) {
				decorationType.dispose();
			}
			currentDecorationTypes = [];

			// 解析每一行的blame信息
			const decorationTypes: vscode.TextEditorDecorationType[] = [];
			const decorationsArray: vscode.DecorationOptions[][] = [];
			
			for (let i = 0; i < blameLines.length - 1; i++) {
				const line = blameLines[i];
				// git blame输出格式: <commit> (<author> <timestamp> <timezone> <line-number>) <content>
				// 示例: ^6fbd380 (testuser 2025-08-28 11:07:59 +0800 1) console.log("Hello World");
				const match = line.match(/^(.*?)\s+\((.*?)\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})\s+.*?\s+\d+\)\s*(.*)$/);
				if (match) {
					const commitId = match[1].replace('^', ''); // 移除可能存在的^前缀
					const author = match[2];
					const timestamp = match[3];
					const lineNumber = i;
					
					// 保存blame信息用于悬停时动态获取
					blameInfo.push({ commitId, author, timestamp, lineNumber });
					
					// 格式化时间戳为 YYYY/MM/DD
					const date = new Date(timestamp);
					const formattedTime = `${date.getFullYear()}/${(date.getMonth() + 1).toString().padStart(2, '0')}/${date.getDate().toString().padStart(2, '0')}`;
					
					// 固定作者名宽度为10个字符，不足的用空格填充
					const paddedAuthor = author.padEnd(10, ' ');
					
					// 设置最大宽度，超过的部分进行裁剪，不足的部分用空格补齐
					const maxContentWidth = 25;
					let contentText = `${formattedTime} ${paddedAuthor}`;
					if (contentText.length > maxContentWidth) {
						contentText = contentText.substring(0, maxContentWidth);
					} else {
						contentText = contentText.padEnd(maxContentWidth, ' ');
					}
					
					// 为每一行创建装饰器类型，使用文本显示
					const decorationType = vscode.window.createTextEditorDecorationType({
						before: {
							contentText: contentText,
							color: 'gray',
							width: 'auto'
						},
						cursor: 'pointer'
					});
					
					// 创建装饰器选项
					const range = new vscode.Range(lineNumber, 0, lineNumber, 0);
					const decoration: vscode.DecorationOptions = {
						range
					};
					
					decorationTypes.push(decorationType);
					if (!decorationsArray[lineNumber]) {
						decorationsArray[lineNumber] = [];
					}
					decorationsArray[lineNumber].push(decoration);
				}
			}
			
			// 保存blame信息用于悬停时动态获取
			blameInfoMap.set(uri.fsPath, blameInfo);

			// 应用装饰器
			for (let i = 0; i < decorationTypes.length; i++) {
				if (decorationsArray[i]) {
					editor.setDecorations(decorationTypes[i], decorationsArray[i]);
				}
			}
			
			// 保存装饰器类型以便后续清除
			currentDecorationTypes = decorationTypes;

			vscode.window.showInformationMessage(`Annotated file with git blame info`);
		} catch (error) {
			console.error(`Error executing git blame: ${error}`);
			vscode.window.showErrorMessage(`Failed to execute git blame: ${error}`);
		}
	});

	// 注册悬停事件提供程序
	const hoverProvider = vscode.languages.registerHoverProvider('*', {
		async provideHover(document, position, token) {
			const uri = document.uri;
			const blameInfo = blameInfoMap.get(uri.fsPath);
			
			if (!blameInfo) {
				return;
			}
			
			// 查找当前行的blame信息
			const lineBlameInfo = blameInfo.find(info => info.lineNumber === position.line);
			
			if (!lineBlameInfo) {
				return;
			}
			
			try {
				// 获取工作区根路径
				const workspaceRoot = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
				if (!workspaceRoot) {
					return;
				}
				
				// 获取commit message
				const { stdout } = await execAsync(`cd "${workspaceRoot}" && git show -s --format='%s' ${lineBlameInfo.commitId}`);
				const commitMessage = stdout.trim();
				
				// 格式化时间戳为 YYYY/MM/DD
				const date = new Date(lineBlameInfo.timestamp);
				const formattedTime = `${date.getFullYear()}/${(date.getMonth() + 1).toString().padStart(2, '0')}/${date.getDate().toString().padStart(2, '0')}`;
				
				// 创建hover内容
				const hoverContent = new vscode.MarkdownString(
					`Commit: ${lineBlameInfo.commitId}\n\n` +
					`Author: ${lineBlameInfo.author}\n\n` +
					`Date: ${formattedTime}\n\n` +
					`Message: ${commitMessage}\n\n` +
					`[Show diff with current](command:gitExplorer.showDiffWithCommit?${encodeURIComponent(JSON.stringify({ uri: uri.toString(), commitId: lineBlameInfo.commitId }))})`
				);
				hoverContent.isTrusted = true;
				
				return new vscode.Hover(hoverContent);
			} catch (error) {
				console.error(`Error getting commit message: ${error}`);
				return;
			}
		}
	});

	const clearGitBlameCommand = vscode.commands.registerCommand('gitExplorer.clearGitBlame', async (uri) => {
		if (!uri) {
			vscode.window.showErrorMessage('No file selected');
			return;
		}

		try {
			// 获取当前活动的文本编辑器
			const editor = vscode.window.activeTextEditor;
			if (!editor || editor.document.uri.fsPath !== uri.fsPath) {
				vscode.window.showErrorMessage('Please open the file in an editor');
				return;
			}

			// 清除装饰器
			for (const decorationType of currentDecorationTypes) {
				decorationType.dispose();
			}
			currentDecorationTypes = [];

			// 清除存储的blame信息
			blameInfoMap.delete(uri.fsPath);

			vscode.window.showInformationMessage(`Cleared git blame annotations`);
		} catch (error) {
			vscode.window.showErrorMessage(`Error in clear git blame command: ${error}`);
		}
	});

	const showDiffCommand = vscode.commands.registerCommand('gitExplorer.showDiff', async (uri) => {
		if (!uri) {
			vscode.window.showErrorMessage('No file selected');
			return;
		}

		try {
			// 获取工作区根路径
			const workspaceRoot = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
			if (!workspaceRoot) {
				vscode.window.showErrorMessage('Unable to determine workspace root');
				return;
			}

			// 使用VS Code内置的git diff功能
			// 这将打开一个diff编辑器，显示文件的更改
			const relativePath = vscode.workspace.asRelativePath(uri);
			await vscode.commands.executeCommand('git.openChange', uri);

			vscode.window.showInformationMessage(`Showing diff for ${relativePath}`);
		} catch (error) {
			console.error(`Error showing diff: ${error}`);
			vscode.window.showErrorMessage(`Failed to show diff: ${error}`);
		}
	});

	const compareWithRevisionCommand = vscode.commands.registerCommand('gitExplorer.compareWithRevision', async (uri) => {
		if (!uri) {
			vscode.window.showErrorMessage('No file selected');
			return;
		}

		try {
			// 获取工作区根路径
			const workspaceRoot = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
			if (!workspaceRoot) {
				vscode.window.showErrorMessage('Unable to determine workspace root');
				return;
			}

			// 获取文件的git历史记录
			// 构造相对于仓库根的路径
			const relativePath = path.relative(workspaceRoot, uri.fsPath);

			// 执行git log命令获取文件的历史记录
			// 格式：commitId, author, date, message
			const { stdout } = await execAsync(
				`cd "${workspaceRoot}" && git log --pretty=format:"%H|%an|%ad|%s" --date=short "${relativePath}"`
			);

			// 解析git log输出
			const logLines = stdout.split('\n').filter(line => line.trim() !== '');
			const revisions = logLines.map(line => {
				const [commitId, author, date, ...messageParts] = line.split('|');
				const message = messageParts.join('|'); // 处理message中可能包含|的情况
				return { commitId, author, date, message };
			});

			// 如果没有历史记录，显示错误消息
			if (revisions.length === 0) {
				vscode.window.showErrorMessage('No revision history found for this file');
				return;
			}

			// 创建QuickPick选项
			const quickPickItems = revisions.map(revision => ({
				label: `${revision.commitId.substring(0, 8)} - ${revision.message}`,
				description: `${revision.author} (${revision.date})`,
				revision: revision
			}));

			// 显示QuickPick让用户选择一个revision
			const selected = await vscode.window.showQuickPick(quickPickItems, {
				placeHolder: 'Select a revision to compare with',
				matchOnDescription: true,
				matchOnDetail: true
			});

			// 如果用户取消选择，直接返回
			if (!selected) {
				return;
			}

			// 使用git show命令获取指定修订版本的文件内容
			const revisionContent = await execAsync(
				`cd "${workspaceRoot}" && git show ${selected.revision.commitId}:"${relativePath}"`
			);

			// 创建临时文件来存储修订版本的内容
			const tempDir = os.tmpdir();
			const tempFilePath = path.join(tempDir, `git_revision_${selected.revision.commitId}_${path.basename(uri.fsPath)}`);
			fs.writeFileSync(tempFilePath, revisionContent.stdout);

			// 创建临时文件的URI
			const tempFileUri = vscode.Uri.file(tempFilePath);

			// 使用vscode.diff命令比较当前文件和临时文件
			const diffEditor = await vscode.commands.executeCommand('vscode.diff', tempFileUri, uri, `Revision ${selected.revision.commitId.substring(0, 8)} ↔ Current`) as vscode.TextEditor;

			// 监听diff编辑器的关闭事件，以便清理临时文件
			const disposable = vscode.window.onDidChangeVisibleTextEditors(editors => {
				// 检查临时文件的编辑器是否还可见
				const tempEditor = editors.find(editor => editor.document.uri.fsPath === tempFilePath);
				if (!tempEditor) {
					// 临时文件的编辑器不再可见，可以安全删除临时文件
					try {
						if (fs.existsSync(tempFilePath)) {
							fs.unlinkSync(tempFilePath);
						}
					} catch (err) {
						console.error(`Failed to delete temporary file: ${err}`);
					}
					// 清理事件监听器
					disposable.dispose();
				}
			});

			vscode.window.showInformationMessage(`Comparing with revision ${selected.revision.commitId.substring(0, 8)}`);
		} catch (error) {
			console.error(`Error comparing with revision: ${error}`);
			vscode.window.showErrorMessage(`Failed to compare with revision: ${error}`);
		}
	});

	const compareWithBranchOrTagCommand = vscode.commands.registerCommand('gitExplorer.compareWithBranchOrTag', async (uri) => {
		if (!uri) {
			vscode.window.showErrorMessage('No file selected');
			return;
		}

		try {
			// 获取工作区根路径
			const workspaceRoot = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
			if (!workspaceRoot) {
				vscode.window.showErrorMessage('Unable to determine workspace root');
				return;
			}

			// 构造相对于仓库根的路径
			const relativePath = path.relative(workspaceRoot, uri.fsPath);

			// 获取所有分支
			const branchOutput = await execAsync(`cd "${workspaceRoot}" && git branch -a`);
			const branches = branchOutput.stdout.split('\n')
				.filter(line => line.trim() !== '')
				.map(line => {
					// 移除星号和空格，获取分支名
					return line.replace('*', '').trim();
				});

			// 获取所有标签
			const tagOutput = await execAsync(`cd "${workspaceRoot}" && git tag -l`);
			const tags = tagOutput.stdout.split('\n').filter(line => line.trim() !== '');

			// 合并分支和标签列表
			const allRefs = [
				...branches.map(ref => ({ label: ref, description: 'Branch', ref })),
				...tags.map(ref => ({ label: ref, description: 'Tag', ref }))
			];

			// 如果没有分支或标签，显示错误消息
			if (allRefs.length === 0) {
				vscode.window.showErrorMessage('No branches or tags found in this repository');
				return;
			}

			// 显示QuickPick让用户选择一个分支或标签
			const selected = await vscode.window.showQuickPick(allRefs, {
				placeHolder: 'Select a branch or tag to compare with',
				matchOnDescription: true,
				matchOnDetail: true
			});

			// 如果用户取消选择，直接返回
			if (!selected) {
				return;
			}

			// 使用git show命令获取指定分支或标签的文件内容
			const revisionContent = await execAsync(
				`cd "${workspaceRoot}" && git show ${selected.ref}:"${relativePath}"`
			);

			// 创建临时文件来存储分支或标签版本的内容
			const tempDir = os.tmpdir();
			const tempFilePath = path.join(tempDir, `git_branch_or_tag_${selected.ref.replace(/\//g, '_')}_${path.basename(uri.fsPath)}`);
			fs.writeFileSync(tempFilePath, revisionContent.stdout);

			// 创建临时文件的URI
			const tempFileUri = vscode.Uri.file(tempFilePath);

			// 使用vscode.diff命令比较当前文件和临时文件
			const diffEditor = await vscode.commands.executeCommand('vscode.diff', tempFileUri, uri, `Branch/Tag ${selected.ref} ↔ Current`) as vscode.TextEditor;

			// 监听diff编辑器的关闭事件，以便清理临时文件
			const disposable = vscode.window.onDidChangeVisibleTextEditors(editors => {
				// 检查临时文件的编辑器是否还可见
				const tempEditor = editors.find(editor => editor.document.uri.fsPath === tempFilePath);
				if (!tempEditor) {
					// 临时文件的编辑器不再可见，可以安全删除临时文件
					try {
						if (fs.existsSync(tempFilePath)) {
							fs.unlinkSync(tempFilePath);
						}
					} catch (err) {
						console.error(`Failed to delete temporary file: ${err}`);
					}
					// 清理事件监听器
					disposable.dispose();
				}
			});

			vscode.window.showInformationMessage(`Comparing with branch/tag ${selected.ref}`);
		} catch (error) {
			console.error(`Error comparing with branch or tag: ${error}`);
			vscode.window.showErrorMessage(`Failed to compare with branch or tag: ${error}`);
		}
	});

	const showDiffWithCommitCommand = vscode.commands.registerCommand('gitExplorer.showDiffWithCommit', async (args: { uri: string, commitId: string }) => {
		const uri = vscode.Uri.parse(args.uri);
		await showRevisionDiff(uri, args.commitId, `Diff: ${args.commitId} vs Current`);
	});

	const showHistoryCommand = vscode.commands.registerCommand('gitExplorer.showHistory', async (uri) => {
		if (!uri) {
			vscode.window.showErrorMessage('No file selected');
			return;
		}

		try {
			// 获取工作区根路径
			const workspaceRoot = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
			if (!workspaceRoot) {
				vscode.window.showErrorMessage('Unable to determine workspace root');
				return;
			}

			// 构造相对于仓库根的路径
			const relativePath = path.relative(workspaceRoot, uri.fsPath);

			// 执行git log命令获取文件的历史记录
			// 格式：commitId, author, date, message
			const { stdout } = await execAsync(
				`cd "${workspaceRoot}" && git log --pretty=format:"%H|%an|%ad|%s" --date=short "${relativePath}"`
			);

			// 解析git log输出
			const logLines = stdout.split('\n').filter(line => line.trim() !== '');
			const revisions = logLines.map(line => {
				const [commitId, author, date, ...messageParts] = line.split('|');
				const message = messageParts.join('|'); // 处理message中可能包含|的情况
				return { commitId, author, date, message };
			});

			// 如果没有历史记录，显示错误消息
			if (revisions.length === 0) {
				vscode.window.showErrorMessage('No revision history found for this file');
				return;
			}

			// 创建QuickPick选项
			const quickPickItems = revisions.map(revision => ({
				label: `${revision.commitId.substring(0, 8)} - ${revision.message}`,
				description: `${revision.author} (${revision.date})`,
				revision: revision
			}));

			// 显示QuickPick让用户选择一个revision
			const selected = await vscode.window.showQuickPick(quickPickItems, {
				placeHolder: 'Select a revision to compare with current',
				matchOnDescription: true,
				matchOnDetail: true
			});

			// 如果用户取消选择，直接返回
			if (!selected) {
				return;
			}

			// 使用git show命令获取指定修订版本的文件内容
			const revisionContent = await execAsync(
				`cd "${workspaceRoot}" && git show ${selected.revision.commitId}:"${relativePath}"`
			);

			// 创建临时文件来存储修订版本的内容
			const tempDir = os.tmpdir();
			const tempFilePath = path.join(tempDir, `git_revision_${selected.revision.commitId}_${path.basename(uri.fsPath)}`);
			fs.writeFileSync(tempFilePath, revisionContent.stdout);

			// 创建临时文件的URI
			const tempFileUri = vscode.Uri.file(tempFilePath);

			// 使用vscode.diff命令比较当前文件和临时文件
			const diffEditor = await vscode.commands.executeCommand('vscode.diff', tempFileUri, uri, `Revision ${selected.revision.commitId.substring(0, 8)} ↔ Current`) as vscode.TextEditor;

			// 监听diff编辑器的关闭事件，以便清理临时文件
			const disposable = vscode.window.onDidChangeVisibleTextEditors(editors => {
				// 检查临时文件的编辑器是否还可见
				const tempEditor = editors.find(editor => editor.document.uri.fsPath === tempFilePath);
				if (!tempEditor) {
					// 临时文件的编辑器不再可见，可以安全删除临时文件
					try {
						if (fs.existsSync(tempFilePath)) {
							fs.unlinkSync(tempFilePath);
						}
					} catch (err) {
						console.error(`Failed to delete temporary file: ${err}`);
					}
					// 清理事件监听器
					disposable.dispose();
				}
			});

			vscode.window.showInformationMessage(`Comparing with revision ${selected.revision.commitId.substring(0, 8)}`);
		} catch (error) {
			console.error(`Error showing history: ${error}`);
			vscode.window.showErrorMessage(`Failed to show history: ${error}`);
		}
	});

	const rollbackCommand = vscode.commands.registerCommand('gitExplorer.rollback', async (uri) => {
		try {
			// 获取工作区根路径
			const workspaceRoot = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
			if (!workspaceRoot) {
				vscode.window.showErrorMessage('Unable to determine workspace root');
				return;
			}

			// 执行git status命令获取变更的文件列表
			const { stdout } = await execAsync(`cd "${workspaceRoot}" && git status --porcelain`);

			// 解析git status输出
			const statusLines = stdout.split('\n').filter(line => line.trim() !== '');
			if (statusLines.length === 0) {
				vscode.window.showInformationMessage('No changes to rollback');
				return;
			}

			// 创建文件列表
			const files = statusLines.map(line => {
				const parts = line.trim().split(/\s+/);
				return {
					path: parts.slice(1).join(' '), // 处理文件名包含空格的情况
					status: parts[0]
				};
			});

			// 创建QuickPick选项
			const quickPickItems = files.map(file => ({
				label: file.path,
				detail: file.status,
				picked: false // 默认不选中
			}));

			// 显示QuickPick让用户选择文件
			const selectedItems = await vscode.window.showQuickPick(quickPickItems, {
				placeHolder: 'Select files to rollback (press Space to select, Enter to confirm)',
				canPickMany: true, // 允许选择多个文件
				matchOnDescription: true,
				matchOnDetail: true
			});

			// 如果用户取消选择，直接返回
			if (!selectedItems || selectedItems.length === 0) {
				vscode.window.showInformationMessage('No files selected for rollback');
				return;
			}

			// 对每个选中的文件执行git checkout命令回滚到上一个提交的版本
			const results = [];
			for (const item of selectedItems) {
				try {
					await execAsync(`cd "${workspaceRoot}" && git checkout HEAD -- "${item.label}"`);
					results.push({ path: item.label, success: true });
				} catch (error) {
					console.error(`Error rolling back file ${item.label}: ${error}`);
					results.push({ path: item.label, success: false, error });
				}
			}

			// 显示结果
			const successCount = results.filter(r => r.success).length;
			const failureCount = results.length - successCount;

			if (failureCount === 0) {
				vscode.window.showInformationMessage(`Successfully rolled back ${successCount} file(s)`);
			} else {
				vscode.window.showErrorMessage(`${successCount} file(s) rolled back successfully, ${failureCount} file(s) failed to rollback`);
				// 在输出面板显示详细错误信息
				const failedResults = results.filter(r => !r.success);
				let errorMessage = 'Failed to rollback the following files:\n';
				failedResults.forEach(result => {
					errorMessage += `- ${result.path}: ${result.error}\n`;
				});
				console.error(errorMessage);
			}
		} catch (error) {
			console.error(`Error getting changed files: ${error}`);
			vscode.window.showErrorMessage(`Failed to get changed files: ${error}`);
		}
	});

	const pushCommand = vscode.commands.registerCommand('gitExplorer.push', async (uri) => {
		try {
			// 获取工作区根路径
			const workspaceRoot = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
			if (!workspaceRoot) {
				vscode.window.showErrorMessage('Unable to determine workspace root');
				return;
			}

			// 创建QuickPick让用户选择是否使用--force选项
			const quickPick = vscode.window.createQuickPick();
			quickPick.placeholder = 'Select push option';
			quickPick.items = [
				{ label: 'Push', detail: 'Normal push' },
				{ label: 'Force Push', detail: 'Push with --force option' }
			];

			// 创建Promise来处理用户选择
			const selectedOption = await new Promise<vscode.QuickPickItem | undefined>(resolve => {
				quickPick.onDidAccept(() => {
					resolve(quickPick.selectedItems[0]);
					quickPick.hide();
				});
				quickPick.onDidHide(() => {
					resolve(undefined);
					quickPick.dispose();
				});
				quickPick.show();
			});

			// 如果用户取消选择，直接返回
			if (!selectedOption) {
				return;
			}

			// 构造git push命令
			let command = `cd "${workspaceRoot}" && git push`;
			if (selectedOption.label === 'Force Push') {
				command += ' --force';
			}

			// 执行git push命令
			const { stdout, stderr } = await execAsync(command);
			
			// 显示成功消息
			vscode.window.showInformationMessage(`Successfully pushed${selectedOption.label === 'Force Push' ? ' (forced)' : ''}`);
			if (stdout) {
				console.log(`Push output: ${stdout}`);
			}
			if (stderr) {
				console.log(`Push stderr: ${stderr}`);
			}
		} catch (error) {
			console.error(`Error executing push command: ${error}`);
			vscode.window.showErrorMessage(`Failed to push: ${error}`);
		}
	});

	const fetchCommand = vscode.commands.registerCommand('gitExplorer.fetch', async (uri) => {
		try {
			// 获取工作区根路径
			const workspaceRoot = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
			if (!workspaceRoot) {
				vscode.window.showErrorMessage('Unable to determine workspace root');
				return;
			}

			// 执行git fetch命令
			const command = `cd "${workspaceRoot}" && git fetch`;
			const { stdout, stderr } = await execAsync(command);
			
			// 显示成功消息
			vscode.window.showInformationMessage('Successfully fetched');
			if (stdout) {
				console.log(`Fetch output: ${stdout}`);
			}
			if (stderr) {
				console.log(`Fetch stderr: ${stderr}`);
			}
		} catch (error) {
			console.error(`Error executing fetch command: ${error}`);
			vscode.window.showErrorMessage(`Failed to fetch: ${error}`);
		}
	});

	const mergeCommand = vscode.commands.registerCommand('gitExplorer.merge', async (uri) => {
		try {
			// 获取工作区根路径
			const workspaceRoot = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
			if (!workspaceRoot) {
				vscode.window.showErrorMessage('Unable to determine workspace root');
				return;
			}
			await vscode.commands.executeCommand('git.merge');
		} catch (error) {
			console.error(`Error executing merge command: ${error}`);
			vscode.window.showErrorMessage(`Failed to merge: ${error}`);
		}
	});

	const rebaseCommand = vscode.commands.registerCommand('gitExplorer.rebase', async(uri) => {
		try {
			// 获取工作区根路径
			const workspaceRoot = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
			if (!workspaceRoot) {
				vscode.window.showErrorMessage('Unable to determine workspace root');
				return;
			}
			await vscode.commands.executeCommand('git.rebase');
		} catch (error) {
			console.error(`Error executing rebase command: ${error}`);
			vscode.window.showErrorMessage(`Failed to rebase: ${error}`);
		}
	});

	const abortCommand = vscode.commands.registerCommand('gitExplorer.abort', async (uri) => {
		try {
			// 获取工作区根路径
			const workspaceRoot = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
			if (!workspaceRoot) {
				vscode.window.showErrorMessage('Unable to determine workspace root');
				return;
			}

			// 创建QuickPick让用户选择中断rebase还是merge
			const quickPick = vscode.window.createQuickPick();
			quickPick.placeholder = 'Select operation to abort';
			quickPick.items = [
				{ label: 'Abort Rebase', detail: 'Abort a conflicting rebase operation' },
				{ label: 'Abort Merge', detail: 'Abort a conflicting merge operation' }
			];

			// 创建Promise来处理用户选择
			const selectedOption = await new Promise<vscode.QuickPickItem | undefined>(resolve => {
				quickPick.onDidAccept(() => {
					resolve(quickPick.selectedItems[0]);
					quickPick.hide();
				});
				quickPick.onDidHide(() => {
					resolve(undefined);
					quickPick.dispose();
				});
				quickPick.show();
			});

			// 如果用户取消选择，直接返回
			if (!selectedOption) {
				return;
			}

			// 构造git命令
			let command = `cd "${workspaceRoot}" && `;
			if (selectedOption.label === 'Abort Rebase') {
				command += 'git rebase --abort';
			} else if (selectedOption.label === 'Abort Merge') {
				command += 'git merge --abort';
			}

			// 执行git命令
			const { stdout, stderr } = await execAsync(command);
			
			// 显示成功消息
			vscode.window.showInformationMessage(`Successfully aborted ${selectedOption.label === 'Abort Rebase' ? 'rebase' : 'merge'} operation`);
			if (stdout) {
				console.log(`Abort output: ${stdout}`);
			}
			if (stderr) {
				console.log(`Abort stderr: ${stderr}`);
			}
		} catch (error) {
			console.error(`Error executing abort command: ${error}`);
			vscode.window.showErrorMessage(`Failed to abort operation: ${error}`);
		}
	});

	const newBranchCommand = vscode.commands.registerCommand('gitExplorer.newBranch', async (uri) => {
		try {
			// 获取工作区根路径
			const workspaceRoot = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
			if (!workspaceRoot) {
				vscode.window.showErrorMessage('Unable to determine workspace root');
				return;
			}

			// 弹出输入框获取branch名称
			const branchName = await vscode.window.showInputBox({
				prompt: 'Enter the name of the new branch',
				placeHolder: 'Branch name'
			});

			// 如果用户取消输入，直接返回
			if (!branchName) {
				return;
			}

			// 执行git命令创建并切换到新分支
			const command = `cd "${workspaceRoot}" && git checkout -b "${branchName}"`;
			const { stdout, stderr } = await execAsync(command);
			
			// 显示成功消息
			vscode.window.showInformationMessage(`Successfully created and switched to branch: ${branchName}`);
			if (stdout) {
				console.log(`New branch output: ${stdout}`);
			}
			if (stderr) {
				console.log(`New branch stderr: ${stderr}`);
			}
		} catch (error) {
			console.error(`Error executing new branch command: ${error}`);
			vscode.window.showErrorMessage(`Failed to create new branch: ${error}`);
		}
	});

	const newTagCommand = vscode.commands.registerCommand('gitExplorer.newTag', async (uri) => {
		try {
			// 获取工作区根路径
			const workspaceRoot = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
			if (!workspaceRoot) {
				vscode.window.showErrorMessage('Unable to determine workspace root');
				return;
			}

			// 弹出输入框获取tag名称
			const tagName = await vscode.window.showInputBox({
				prompt: 'Enter the name of the new tag',
				placeHolder: 'Tag name'
			});

			// 如果用户取消输入，直接返回
			if (!tagName) {
				return;
			}

			// 执行git命令创建新tag
			const command = `cd "${workspaceRoot}" && git tag "${tagName}"`;
			const { stdout, stderr } = await execAsync(command);
			
			// 显示成功消息
			vscode.window.showInformationMessage(`Successfully created tag: ${tagName}`);
			if (stdout) {
				console.log(`New tag output: ${stdout}`);
			}
			if (stderr) {
				console.log(`New tag stderr: ${stderr}`);
			}
		} catch (error) {
			console.error(`Error executing new tag command: ${error}`);
			vscode.window.showErrorMessage(`Failed to create new tag: ${error}`);
		}
	});

	context.subscriptions.push(commitFileCommand);
	context.subscriptions.push(addCommand);
	context.subscriptions.push(annotateWithGitBlameCommand);
	context.subscriptions.push(clearGitBlameCommand);
	context.subscriptions.push(hoverProvider);
	context.subscriptions.push(showDiffCommand);
	context.subscriptions.push(compareWithRevisionCommand);
	context.subscriptions.push(compareWithBranchOrTagCommand);
	context.subscriptions.push(showDiffWithCommitCommand);
	context.subscriptions.push(showHistoryCommand);
	context.subscriptions.push(rollbackCommand);
	context.subscriptions.push(pushCommand);
	context.subscriptions.push(fetchCommand);
	context.subscriptions.push(mergeCommand);
	context.subscriptions.push(rebaseCommand);
	context.subscriptions.push(abortCommand);
	context.subscriptions.push(newBranchCommand);
	context.subscriptions.push(newTagCommand);
}

export function deactivate() {
	// 插件停用时的清理工作
}