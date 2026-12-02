"""Windows paths and PowerShell reads for PromptDesk's shared usage scanner."""
import html
import importlib.util
import json
import ntpath
import os
from pathlib import Path
import re
import sys

here = Path(__file__).resolve().parent
source = here / 'usage-scan.py'
if not source.is_file():
    source = here.parent / 'Assets' / 'usage-scan.py'
spec = importlib.util.spec_from_file_location('promptdesk_usage', source)
shared = importlib.util.module_from_spec(spec)
spec.loader.exec_module(shared)


class WindowsScanner(shared.Scanner):
    def __init__(self, home, store, prompts):
        super().__init__(home, store, prompts)
        self.readable = set()

    def skill_root(self, tool):
        if tool == 'Codex':
            custom = os.environ.get('PROMPTDESK_CODEX_SKILLS')
            if custom and (Path(custom).is_absolute() or ntpath.isabs(custom)):
                return Path(custom)
            return self.home / '.agents' / 'skills'
        return super().skill_root(tool)

    def skill_path(self, value, tool, cwd=''):
        if not isinstance(value, str) or not value:
            return None
        homes = {
            'userprofile': str(self.home),
            'codex_home': os.environ.get('CODEX_HOME', str(self.home / '.codex')),
            'dsh_home': os.environ.get('DSH_HOME', str(self.home / '.dsh')),
        }
        expanded = re.sub(r'^\$env:(USERPROFILE|CODEX_HOME|DSH_HOME)(?=[\\/]|$)',
                          lambda m: homes[m[1].lower()], value, flags=re.I)
        expanded = re.sub(r'^%(USERPROFILE|CODEX_HOME|DSH_HOME)%(?=[\\/]|$)',
                          lambda m: homes[m[1].lower()], expanded, flags=re.I)
        expanded = re.sub(r'^\$HOME(?=[\\/]|$)', lambda _: str(self.home), expanded, flags=re.I)
        if expanded.startswith(('~/', '~\\')):
            expanded = ntpath.join(str(self.home), expanded[2:])
        if not ntpath.isabs(expanded):
            expanded = ntpath.join(cwd, expanded)

        def normalized(p):
            p = ntpath.normcase(ntpath.normpath(str(p)))
            if p.startswith('\\\\?\\unc\\'):
                return '\\\\' + p[8:]
            return p[4:] if p.startswith('\\\\?\\') else p

        package, filename = ntpath.split(normalized(expanded))
        root, folder = ntpath.split(package)
        if filename != 'skill.md' or root != normalized(self.skill_root(tool)):
            return None
        return self.names.get(folder) if folder.startswith('promptdesk-') else None

    def shell_reads(self, command, tool, cwd):
        if not isinstance(command, str):
            return set()
        # Preserve backslashes in Windows paths, including single-quoted paths
        # containing spaces. Match direct reads; mentions and shell output don't count.
        tokens = re.findall(r"""'(?:''|[^'])*'|"(?:""|[^"])*"|[^\s'";&|]+|[;&|]""", command)
        if tokens and tokens[0].lower() in ('get-content', 'gc', 'cat', 'type', 'head', 'tail'):
            result = set()
            for token in tokens[1:]:
                if token in (';', '&', '|'):
                    break
                if token.startswith(("'", '"')):
                    quote = token[0]
                    token = token[1:-1].replace(quote * 2, quote)
                ident = self.skill_path(token, tool, cwd)
                if ident:
                    result.add(ident)
            return result
        return super().shell_reads(command, tool, cwd)

    def codex(self, record, state, session):
        payload = record.get('payload', {})
        if record.get('type') == 'response_item' and payload.get('type') == 'message' and payload.get('role') == 'user':
            content = []
            for block in payload.get('content', []):
                text = block.get('text', '').strip()
                if block.get('type') != 'skill' and text.startswith('<skill>') and '</skill>' in text:
                    for entry in re.findall(r'<path>\s*([^<>]+?)\s*</path>', text):
                        # Reuse the structured block parser and its session/turn de-duplication.
                        content.append({'type': 'skill', 'path': html.unescape(entry)})
                else:
                    content.append(block)
            record = {**record, 'payload': {**payload, 'content': content}}
        return super().codex(record, state, session)

    def scan_file(self, path, adapter, compressed=False):
        super().scan_file(path, adapter, compressed)
        self.readable.add('Codex' if adapter == self.codex else 'DeepSeek Harness')

    def run(self):
        result = super().run()
        for tool in ('Codex', 'DeepSeek Harness'):
            if tool not in self.readable and result['status'][tool] == '已接入本地技能加载记录':
                result['status'][tool] = '未找到可读的近期本地记录'
        return result


if __name__ == '__main__':
    request = json.load(sys.stdin)
    scanner = WindowsScanner(request['home'], request['store'], request['prompts'])
    try:
        print(json.dumps(scanner.run(), ensure_ascii=False))
    finally:
        scanner.db.close()
