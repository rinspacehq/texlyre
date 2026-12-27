// SPDX-License-Identifier: AGPL-3.0-or-later
const symbols:Record<string,string> = {
	'\\frac':'分数','\\sqrt':'根号','\\sum':'求和','\\int':'积分','\\alpha':'阿尔法','\\beta':'贝塔',
	'\\leq':'小于等于','\\geq':'大于等于','\\infty':'无穷','\\times':'乘','\\cdot':'乘',
	'=':'等于','+':'加','-':'减','/':'除以','^':'上标','_':'下标','{':'左花括号','}':'右花括号',
};
export function speakText(text:string){
	return text.replace(/\\[a-zA-Z]+|[=+/^_{}-]/g,s=>' '+(symbols[s]??s)+' ').replace(/\s+/g,' ').trim();
}
