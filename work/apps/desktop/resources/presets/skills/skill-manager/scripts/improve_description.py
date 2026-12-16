#!/usr/bin/env python3
"""根据评估结果改进技能描述。

接收评估结果（来自 run_eval.py），并以子进程方式调用 `claude -p` 生成改进后的描述
（认证方式与 run_eval.py 相同——使用当前会话的 Claude Code 认证，无需单独设置
ANTHROPIC_API_KEY）。
"""

import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path

from scripts.utils import parse_skill_md


def _call_claude(prompt: str, model: str | None, timeout: int = 300) -> str:
    """通过标准输入向 `claude -p` 传入提示词并返回文本响应。

    提示词内嵌完整 SKILL.md 正文，很容易超过适合 argv 的长度，因此使用标准输入
    （而不是 argv）传递。
    """
    cmd = ["claude", "-p", "--output-format", "text"]
    if model:
        cmd.extend(["--model", model])

    # 移除 CLAUDECODE 环境变量，以允许在 Claude Code 会话中嵌套运行 claude -p。
    # 该保护用于避免交互式终端冲突；以编程方式使用子进程是安全的。此模式与
    # run_eval.py 相同。
    env = {k: v for k, v in os.environ.items() if k != "CLAUDECODE"}

    result = subprocess.run(
        cmd,
        input=prompt,
        capture_output=True,
        text=True,
        env=env,
        timeout=timeout,
    )
    if result.returncode != 0:
        raise RuntimeError(
            f"claude -p 退出，状态码为 {result.returncode}\n标准错误：{result.stderr}"
        )
    return result.stdout


def improve_description(
    skill_name: str,
    skill_content: str,
    current_description: str,
    eval_results: dict,
    history: list[dict],
    model: str,
    test_results: dict | None = None,
    log_dir: Path | None = None,
    iteration: int | None = None,
) -> str:
    """调用 Claude，根据评估结果改进描述。"""
    failed_triggers = [
        r for r in eval_results["results"]
        if r["should_trigger"] and not r["pass"]
    ]
    false_triggers = [
        r for r in eval_results["results"]
        if not r["should_trigger"] and not r["pass"]
    ]

    # 构建得分摘要
    train_score = f"{eval_results['summary']['passed']}/{eval_results['summary']['total']}"
    if test_results:
        test_score = f"{test_results['summary']['passed']}/{test_results['summary']['total']}"
        scores_summary = f"训练集：{train_score}，测试集：{test_score}"
    else:
        scores_summary = f"训练集：{train_score}"

    prompt = f"""你正在为一个名为“{skill_name}”的 Claude Code 技能优化描述。“技能”有些类似提示词，但采用渐进式披露：Claude 在决定是否使用该技能时会看到标题和描述；如果决定使用，就会读取包含更多详细信息的 .md 文件，其中还可能链接到技能文件夹内的辅助文件、脚本、补充文档或示例等资源。

该描述会出现在 Claude 的“available_skills”列表中。用户发出查询时，Claude 只根据标题和此描述决定是否调用该技能。你的目标是写出一段描述：相关查询应触发该技能，不相关查询则不应触发。

当前描述如下：
<current_description>
"{current_description}"
</current_description>

当前得分（{scores_summary}）：
<scores_summary>
"""
    if failed_triggers:
        prompt += "未触发（本应触发，但没有触发）：\n"
        for r in failed_triggers:
            prompt += f'  - “{r["query"]}”（{r["runs"]} 次运行中触发 {r["triggers"]} 次）\n'
        prompt += "\n"

    if false_triggers:
        prompt += "误触发（发生了触发，但本不应触发）：\n"
        for r in false_triggers:
            prompt += f'  - “{r["query"]}”（{r["runs"]} 次运行中触发 {r["triggers"]} 次）\n'
        prompt += "\n"

    if history:
        prompt += "先前的尝试（不要重复这些写法——请尝试结构明显不同的方案）：\n\n"
        for h in history:
            train_s = f"{h.get('train_passed', h.get('passed', 0))}/{h.get('train_total', h.get('total', 0))}"
            test_s = f"{h.get('test_passed', '?')}/{h.get('test_total', '?')}" if h.get('test_passed') is not None else None
            score_str = f"训练集={train_s}" + (f"，测试集={test_s}" if test_s else "")
            prompt += f'<attempt {score_str}>\n'
            prompt += f'描述：“{h["description"]}”\n'
            if "results" in h:
                prompt += "训练结果：\n"
                for r in h["results"]:
                    status = "通过" if r["pass"] else "失败"
                    prompt += f'  [{status}] “{r["query"][:80]}”（触发 {r["triggers"]}/{r["runs"]}）\n'
            if h.get("note"):
                prompt += f'备注：{h["note"]}\n'
            prompt += "</attempt>\n\n"

    prompt += f"""</scores_summary>

技能内容（用于了解该技能的作用）：
<skill_content>
{skill_content}
</skill_content>

根据这些失败案例，编写一段更可能正确触发的新描述。所谓“根据失败案例”，需要谨慎把握，因为我们不希望过度拟合眼前的具体案例。不要不断扩充“该技能应该或不应该为哪些具体查询触发”的清单；应从失败案例中概括更广泛的用户意图类别，以及该技能适用或不适用的情境。原因有两点：

1. 避免过度拟合。
2. 清单可能变得很长，而且描述会注入所有查询；系统中还可能有很多技能，因此不能让任何一个描述占用过多空间。

具体而言，即使会牺牲一些准确性，描述也不应超过约 100～200 个英文单词或同等信息量。硬性上限为 1024 个字符，超过后会被截断，因此请明显低于该上限。

以下是一些经验证有效的描述写作建议：
- 使用祈使语气来表述技能，例如“使用此技能来……”，而不是“此技能会……”。
- 技能描述应聚焦用户意图和用户希望达成的目标，而不是技能实现方式的细节。
- 该描述会与其他技能争夺 Claude 的注意力，因此要有辨识度，并让人一眼认出。
- 如果多次尝试后仍有很多失败，请改变思路，尝试不同的句式或措辞。

请发挥创造力，在不同迭代中变换风格。你会有多次机会尝试不同方法，最后只会采用得分最高的方案。

请只在 <new_description> 标签中返回新的描述文本，不要输出其他内容。"""

    text = _call_claude(prompt, model)

    match = re.search(r"<new_description>(.*?)</new_description>", text, re.DOTALL)
    description = match.group(1).strip().strip('"') if match else text.strip().strip('"')

    transcript: dict = {
        "iteration": iteration,
        "prompt": prompt,
        "response": text,
        "parsed_description": description,
        "char_count": len(description),
        "over_limit": len(description) > 1024,
    }

    # 安全兜底：提示词已说明 1024 字符的硬性上限，但如果模型仍然超出限制，
    # 就发起一次全新的单轮调用，引用过长版本并要求缩写。（旧 SDK 路径会把这一步
    # 作为真正的多轮对话执行；`claude -p` 是单次调用，因此这里把先前输出直接
    # 嵌入新提示词。）
    if len(description) > 1024:
        shorten_prompt = (
            f"{prompt}\n\n"
            f"---\n\n"
            f"先前一次尝试生成了以下描述，其长度为 {len(description)} 个字符，"
            f"超过了 1024 字符的硬性上限：\n\n"
            f'“{description}”\n\n'
            f"请在保留最重要的触发词和意图覆盖范围的同时，将它改写为少于 1024 个字符。"
            f"只在 <new_description> 标签中返回新的描述。"
        )
        shorten_text = _call_claude(shorten_prompt, model)
        match = re.search(r"<new_description>(.*?)</new_description>", shorten_text, re.DOTALL)
        shortened = match.group(1).strip().strip('"') if match else shorten_text.strip().strip('"')

        transcript["rewrite_prompt"] = shorten_prompt
        transcript["rewrite_response"] = shorten_text
        transcript["rewrite_description"] = shortened
        transcript["rewrite_char_count"] = len(shortened)
        description = shortened

    transcript["final_description"] = description

    if log_dir:
        log_dir.mkdir(parents=True, exist_ok=True)
        log_file = log_dir / f"improve_iter_{iteration or 'unknown'}.json"
        log_file.write_text(json.dumps(transcript, indent=2))

    return description


def main():
    parser = argparse.ArgumentParser(description="根据评估结果改进技能描述")
    parser.add_argument("--eval-results", required=True, help="评估结果 JSON 的路径（来自 run_eval.py）")
    parser.add_argument("--skill-path", required=True, help="技能目录路径")
    parser.add_argument("--history", default=None, help="历史记录 JSON 的路径（先前的尝试）")
    parser.add_argument("--model", required=True, help="用于改进描述的模型")
    parser.add_argument("--verbose", action="store_true", help="把思考过程输出到标准错误")
    args = parser.parse_args()

    skill_path = Path(args.skill_path)
    if not (skill_path / "SKILL.md").exists():
        print(f"错误：未在以下位置找到 SKILL.md：{skill_path}", file=sys.stderr)
        sys.exit(1)

    eval_results = json.loads(Path(args.eval_results).read_text())
    history = []
    if args.history:
        history = json.loads(Path(args.history).read_text())

    name, _, content = parse_skill_md(skill_path)
    current_description = eval_results["description"]

    if args.verbose:
        print(f"当前描述：{current_description}", file=sys.stderr)
        print(f"得分：{eval_results['summary']['passed']}/{eval_results['summary']['total']}", file=sys.stderr)

    new_description = improve_description(
        skill_name=name,
        skill_content=content,
        current_description=current_description,
        eval_results=eval_results,
        history=history,
        model=args.model,
    )

    if args.verbose:
        print(f"改进后：{new_description}", file=sys.stderr)

    # 以 JSON 输出新描述和更新后的历史记录
    output = {
        "description": new_description,
        "history": history + [{
            "description": current_description,
            "passed": eval_results["summary"]["passed"],
            "failed": eval_results["summary"]["failed"],
            "total": eval_results["summary"]["total"],
            "results": eval_results["results"],
        }],
    }
    print(json.dumps(output, indent=2))


if __name__ == "__main__":
    main()
