import os
from pathlib import Path
from google import genai
from google.genai import types

# The API key is read automatically from the GEMINI_API_KEY environment variable
client = genai.Client()

def collect_source_code(target_dirs=("src", "app"), extensions=(".py", ".ts", ".js")):
    code_blocks = []
    for root, _, files in os.walk("."):
        if any(part.startswith(".") or part == "node_modules" for part in Path(root).parts):
            continue
        for file in sorted(files):
            if file.endswith(extensions):
                path = Path(root) / file
                try:
                    content = path.read_text(encoding="utf-8")
                    code_blocks.append(f"### File: {path}\n```\n{content}\n```")
                except Exception:
                    pass
    return "\n\n".join(code_blocks)

def main():
    source_context = collect_source_code()
    if not source_context:
        print("No target source code found.")
        return

    prompt = f"""
Analyze the entire source code below and generate technical documentation suitable for the GitHub Wiki home page (Home.md) in English Markdown.

# Required Sections
1. Project Overview & Purpose
2. Directory Structure & Key File Roles
3. Architecture & Workflow (include Mermaid diagrams where helpful)
4. Setup & Usage

# Source Code
{source_context}
"""

    response = client.models.generate_content(
        model="gemini-3.5-flash-lite",
        contents=prompt,
        config=types.GenerateContentConfig(
            system_instruction="You are an expert software architect. Write accurate, clear, and well-structured technical documentation in English based strictly on the provided code.",
            temperature=0.2,
        ),
    )

    wiki_dir = Path("wiki_repo")
    wiki_dir.mkdir(exist_ok=True)
    (wiki_dir / "Home.md").write_text(response.text, encoding="utf-8")
    print("Home.md has been generated.")

if __name__ == "__main__":
    main()
