package main

import (
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestShellEnvironmentPrefersSelectedInterpreterModules(t *testing.T) {
	realShell := filepath.Join(t.TempDir(), "selected-pwsh", "pwsh.exe")
	modules := filepath.Join(filepath.Dir(realShell), "Modules")
	foreign := filepath.Join(t.TempDir(), "other-powershell", "Modules")
	extension := filepath.Join(t.TempDir(), "custom-modules")
	env := []string{"PATH=keep-this", "PSModulePath=" + foreign + ";" + extension, "OTHER=unchanged"}
	before := append([]string(nil), env...)
	got := shellEnvironment(realShell, env)
	want := []string{"PATH=keep-this", "OTHER=unchanged", "PSModulePath=" + modules + ";" + foreign + ";" + extension}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %#v, want %#v", got, want)
	}
	if !reflect.DeepEqual(env, before) {
		t.Fatal("mutated parent environment")
	}
}

func TestShellEnvironmentHandlesWindowsKeyCasingAndRepeatedCalls(t *testing.T) {
	realShell := filepath.Join(t.TempDir(), "powershell.exe")
	modules := filepath.Join(filepath.Dir(realShell), "Modules")
	env := []string{"PSMODULEPATH=obsolete", "pSmOdUlEpAtH=custom;" + strings.ToUpper(modules) + ";;" + modules + ";another"}
	once := shellEnvironment(realShell, env)
	want := []string{"PSModulePath=" + modules + ";custom;another"}
	if !reflect.DeepEqual(once, want) {
		t.Fatalf("got %#v, want %#v", once, want)
	}
	if twice := shellEnvironment(realShell, once); !reflect.DeepEqual(twice, once) {
		t.Fatalf("non-idempotent environment: %#v", twice)
	}
}

func TestShellEnvironmentHandlesMissingOrEmptyModulePath(t *testing.T) {
	realShell := filepath.Join(t.TempDir(), "powershell.exe")
	modules := filepath.Join(filepath.Dir(realShell), "Modules")
	for _, env := range [][]string{nil, {"PSModulePath="}} {
		if got := shellEnvironment(realShell, env); !reflect.DeepEqual(got, []string{"PSModulePath=" + modules}) {
			t.Fatalf("got %#v", got)
		}
	}
}

func TestWithPythonUTF8DefaultsWithoutMutatingParent(t *testing.T) {
	for _, env := range [][]string{{"PATH=keep"}, {"PATH=keep", "pythonioencoding="}} {
		before := append([]string(nil), env...)
		got := withPythonUTF8(env)
		if !reflect.DeepEqual(got, []string{"PATH=keep", "PYTHONIOENCODING=utf-8"}) {
			t.Fatalf("缺省标准流编码错误：%#v", got)
		}
		if !reflect.DeepEqual(env, before) || !reflect.DeepEqual(withPythonUTF8(got), got) {
			t.Fatal("修改了父环境或重复调用不幂等")
		}
	}
}

func TestWithPythonUTF8KeepsExplicitCallerChoice(t *testing.T) {
	for _, preset := range []string{"PYTHONIOENCODING=gbk", "pythonioencoding=utf-8:replace", "pythonutf8=0", "PYTHONUTF8=1"} {
		env := []string{"PATH=keep", preset}
		if got := withPythonUTF8(env); !reflect.DeepEqual(got, env) {
			t.Fatalf("覆盖了显式编码 %q：%#v", preset, got)
		}
	}
	if got := withPythonUTF8([]string{"PYTHONUTF8="}); !reflect.DeepEqual(got, []string{"PYTHONUTF8=", "PYTHONIOENCODING=utf-8"}) {
		t.Fatalf("空变量不应阻止缺省设置：%#v", got)
	}
}
