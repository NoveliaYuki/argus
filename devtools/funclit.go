//go:build ignore

// funclit.go holds a function literal declared at package level to the length
// of a declared function, counted as funlen counts one: funlen itself reads no
// literal. `make lint` (lint.mjs) gives it the Go files, a line each.
package main

import (
	"bufio"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
)

// The limit of funlen in golangci.yml.
const limit = 60

func main() {
	over := false
	files := bufio.NewScanner(os.Stdin)
	for files.Scan() {
		over = check(files.Text()) || over
	}
	if over {
		os.Exit(1)
	}
}

// check names the long literals of one file and says whether there are any.
func check(path string) (over bool) {
	set := token.NewFileSet()
	file, err := parser.ParseFile(set, path, nil, parser.ParseComments)
	if err != nil {
		fmt.Println(err)
		return true
	}
	for _, decl := range file.Decls {
		if _, declared := decl.(*ast.FuncDecl); declared {
			continue
		}
		ast.Inspect(decl, func(node ast.Node) bool {
			literal, ok := node.(*ast.FuncLit)
			if !ok {
				return true
			}
			if n := length(set, file, literal); n > limit {
				at := set.Position(literal.Pos())
				fmt.Printf("%s:%d:%d: Function literal is too long (%d > %d)\n", path, at.Line, at.Column, n, limit)
				over = true
			}
			// What is inside counts as part of it.
			return false
		})
	}
	return over
}

// length is the lines between the first and the last one, comments left out.
func length(set *token.FileSet, file *ast.File, node ast.Node) int {
	first, last := set.Position(node.Pos()).Line, set.Position(node.End()).Line
	n := last - first - 1
	for _, group := range file.Comments {
		if set.Position(group.Pos()).Line > first && set.Position(group.End()).Line < last {
			n -= len(group.List)
		}
	}
	return n
}
