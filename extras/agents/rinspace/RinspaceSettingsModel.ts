// SPDX-License-Identifier: AGPL-3.0-or-later
export const labels={
	login:'登录状态',budget:'善功和配额',network:'网络连接',model:'模型服务',compile:'编译器',other:'本机环境',
};
export function problemArea(error:string):keyof typeof labels{
	if(/登录|会话|unauth|session|401/i.test(error))return 'login';
	if(/预算|善功|余额|限流|频繁|quota|budget|429/i.test(error))return 'budget';
	if(/编译|诊断|compile|typst|latex/i.test(error))return 'compile';
	if(/网络|中断|断开|超时|offline|network|fetch|timeout/i.test(error))return 'network';
	if(/模型|服务|回合|model|503|依赖/i.test(error))return 'model';
	return 'other';
}
