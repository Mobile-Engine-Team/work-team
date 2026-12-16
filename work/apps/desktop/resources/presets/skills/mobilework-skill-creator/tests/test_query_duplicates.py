"""Execute the actual query editor script with Node; no browser layout claim."""
from __future__ import annotations

import json
import re
import shutil
import subprocess
import unittest
from pathlib import Path


TEMPLATE = Path(__file__).resolve().parents[1] / "assets" / "eval_review.html"


def query_editor(items, actions=None):
    source = TEMPLATE.read_text(encoding="utf-8")
    script = re.search(r'<script id="app-script">([\s\S]*?)</script>', source).group(1)
    payload = {"mode": "queries", "items": items, "client_scan": {
        "patterns": [], "assignment": {"source": "$a", "flags": "g"},
        "placeholder": {"source": "$a", "flags": ""}}}
    program = r'''
const elements={}, downloads=[]; let focused=null, pendingBlob=null;
class Element {
 constructor(tag){this.tagName=tag;this.children=[];this.handlers={};this.attributes={};this.dataset={};this.value="";this.textContent="";}
 set id(value){this._id=value;elements[value]=this;} get id(){return this._id;}
 append(...nodes){this.children.push(...nodes);} replaceChildren(...nodes){this.children=nodes;}
 setAttribute(name,value){this.attributes[name]=value;}
 addEventListener(name,handler){this.handlers[name]=handler;}
 focus(){focused=this.id;} click(){if(this.tagName==="a")downloads.push(JSON.parse(pendingBlob.parts.join("")));else this.handlers.click?.();}
}
for(const id of ["report-data","skill-name","queries","page-title","page-note","query-count","query-list","query-status","add-query","export-queries"]){const item=new Element("div");item.id=id;}
const document={getElementById:id=>elements[id],createElement:tag=>new Element(tag)};
const URL={createObjectURL:blob=>{pendingBlob=blob;return "blob:test"},revokeObjectURL:()=>{}};
class Blob {constructor(parts){this.parts=parts;}}
const setTimeout=()=>{};
'''
    program += "elements['report-data'].textContent=" + json.dumps(json.dumps(payload)) + ";\n" + script
    program += "\nconst actions=" + json.dumps(actions or [{"kind": "export"}]) + ";\n"
    program += r'''
const observations=[];
for(const action of actions){
 if(action.kind==="edit"){const element=elements["query-"+action.index];element.value=action.value;element.handlers.input();}
 else elements["export-queries"].handlers.click();
 observations.push({downloads:downloads.length,focused,status:elements["query-status"].textContent,invalid:Object.keys(elements).filter(key=>/^query-\d+$/.test(key)).sort().map(key=>elements[key].attributes["aria-invalid"])});
}
console.log(JSON.stringify({downloads,observations}));
'''
    result = subprocess.run([shutil.which("node"), "-"], input=program, encoding="utf-8", capture_output=True, check=True)
    return json.loads(result.stdout)


@unittest.skipUnless(shutil.which("node"), "Node unavailable; query editor behavior not run")
class QueryDuplicateTests(unittest.TestCase):
    def test_duplicate_trimmed_queries_mark_both_and_focus_repeated_row(self):
        observed = query_editor([{"query": "\u0085核对材料\u001c", "should_trigger": True},
                                 {"query": " 核对材料\u3000", "should_trigger": False}])
        self.assertEqual(observed["downloads"], [])
        state = observed["observations"][-1]
        self.assertEqual(state["invalid"], ["true", "true"])
        self.assertEqual(state["focused"], "query-1")
        self.assertIn("1、2", state["status"])
        self.assertNotIn("核对材料", state["status"])

    def test_python_strip_whitespace_and_case_sensitive_identity(self):
        whitespace = "".join(chr(value) for value in range(0x110000) if chr(value).isspace())
        queries = [whitespace + "Alpha" + whitespace, "alpha", "\ufeffAlpha\ufeff", "\u200bAlpha\u200b"]
        observed = query_editor([{"query": query, "should_trigger": True} for query in queries])
        self.assertEqual([row["query"] for row in observed["downloads"][0]], [query.strip() for query in queries])

    def test_blank_query_blocks_and_focuses_the_blank_row(self):
        observed = query_editor([{"query": "有效", "should_trigger": True}, {"query": "\u0085\u001f", "should_trigger": False}])
        self.assertEqual(observed["downloads"], [])
        self.assertEqual(observed["observations"][-1]["focused"], "query-1")
        self.assertEqual(observed["observations"][-1]["invalid"], ["false", "true"])

    def test_correcting_duplicate_keeps_all_rows_and_allows_export(self):
        observed = query_editor([{"query": "相同", "should_trigger": True}, {"query": "相同", "should_trigger": False}],
                                [{"kind": "export"}, {"kind": "edit", "index": 1, "value": " 不同 "}, {"kind": "export"}])
        self.assertEqual(observed["observations"][0]["downloads"], 0)
        self.assertEqual(observed["observations"][-1]["invalid"], ["false", "false"])
        self.assertEqual(observed["downloads"], [[{"query": "相同", "should_trigger": True}, {"query": "不同", "should_trigger": False}]])

    def test_empty_list_cannot_export(self):
        self.assertEqual(query_editor([])["downloads"], [])


if __name__ == "__main__":
    unittest.main()
