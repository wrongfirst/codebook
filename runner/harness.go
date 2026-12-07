package main

import (
	"regexp"
	"strings"
)

// PythonHarness provides standard data structures, converters, and test assertions for Python.
const PythonHarness = `from __future__ import annotations
import collections
from collections import defaultdict, deque, Counter
import heapq
import math

class ListNode:
    def __init__(self, val: int = 0, next: ListNode | None = None):
        self.val = val
        self.next = next

    def __repr__(self):
        return f"ListNode({self.val})"

class TreeNode:
    def __init__(self, val: int = 0, left: TreeNode | None = None, right: TreeNode | None = None):
        self.val = val
        self.left = left
        self.right = right

    def __repr__(self):
        return f"TreeNode({self.val})"

class Node:
    def __init__(
        self,
        val: int = 0,
        neighbors: list[Node] | None = None,
        next: Node | None = None,
        random: Node | None = None,
        prev: Node | None = None,
    ):
        self.val = val
        self.neighbors = neighbors if neighbors is not None else []
        self.next = next
        self.random = random
        self.prev = prev

    def __repr__(self):
        return f"Node({self.val})"

class Interval:
    def __init__(self, start: int = 0, end: int = 0):
        self.start = start
        self.end = end

    def __repr__(self):
        return f"Interval({self.start}, {self.end})"


def list_to_linked_list(arr: list[int]) -> ListNode | None:
    if not arr:
        return None
    head = ListNode(arr[0])
    curr = head
    for v in arr[1:]:
        curr.next = ListNode(v)
        curr = curr.next
    return head

def linked_list_to_list(head: ListNode | None) -> list[int]:
    res = []
    curr = head
    seen = set()
    while curr:
        if id(curr) in seen:
            break
        seen.add(id(curr))
        res.append(curr.val)
        curr = curr.next
    return res

def list_to_tree(arr: list[int | None]) -> TreeNode | None:
    if not arr or arr[0] is None:
        return None
    root = TreeNode(arr[0])
    queue = collections.deque([root])
    i = 1
    while queue and i < len(arr):
        node = queue.popleft()
        if i < len(arr) and arr[i] is not None:
            node.left = TreeNode(arr[i])
            queue.append(node.left)
        i += 1
        if i < len(arr) and arr[i] is not None:
            node.right = TreeNode(arr[i])
            queue.append(node.right)
        i += 1
    return root

def tree_to_list(root: TreeNode | None) -> list[int | None]:
    if not root:
        return []
    res: list[int | None] = []
    queue = collections.deque([root])
    while queue:
        node = queue.popleft()
        if node:
            res.append(node.val)
            queue.append(node.left)
            queue.append(node.right)
        else:
            res.append(None)
    while res and res[-1] is None:
        res.pop()
    return res

def make_cycle(arr: list[int], pos: int) -> ListNode | None:
    head = list_to_linked_list(arr)
    if pos == -1 or not head:
        return head
    tail = head
    target = None
    idx = 0
    while tail:
        if idx == pos:
            target = tail
        if not tail.next:
            break
        tail = tail.next
        idx += 1
    if tail and target:
        tail.next = target
    return head

def ints_to_tree(*vals: int) -> TreeNode | None:
    if not vals:
        return None
    return list_to_tree(list(vals))

def tree_to_ints(root: TreeNode | None) -> list[int]:
    raw = tree_to_list(root)
    return [v for v in raw if v is not None]

def build_graph(adj: list[list[int]]) -> Node | None:
    if not adj:
        return None
    nodes = [Node(i + 1) for i in range(len(adj))]
    for i, neighbors in enumerate(adj):
        for nei in neighbors:
            nodes[i].neighbors.append(nodes[nei - 1])
    return nodes[0]

def graph_to_adj(node: Node | None) -> list[list[int]]:
    if not node:
        return []
    visited: dict[int, Node] = {}
    def dfs(n: Node):
        if n.val in visited:
            return
        visited[n.val] = n
        for nei in (n.neighbors or []):
            dfs(nei)
    dfs(node)
    adj: list[list[int]] = []
    for i in range(1, len(visited) + 1):
        if i in visited:
            adj.append([nei.val for nei in (visited[i].neighbors or [])])
        else:
            adj.append([])
    return adj

def normalize_nested(groups: object) -> object:
    if not isinstance(groups, list):
        return groups
    normalized = [normalize_nested(g) for g in groups]
    try:
        return sorted(normalized)
    except TypeError:
        return sorted(normalized, key=lambda x: repr(x))

def sort_strings(arr: list[str]) -> list[str]:
    return sorted(arr)

def sort_ints(arr: list[int]) -> list[int]:
    return sorted(arr)

class Tests:
    @staticmethod
    def bool_check(msg: str, b: bool):
        if b:
            print(f"Test passed: {msg}")
        else:
            print(f"Test failed: {msg}")
            raise Exception(f"Test failed: {msg}")

    @staticmethod
    def equal_check(msg: str, expected, actual):
        if expected == actual:
            print(f"Test passed: {msg}")
        else:
            print(f"Test failed: {msg}\nExpected: {repr(expected)}\nActual:   {repr(actual)}")
            raise Exception(f"Test failed: {msg}")

    @staticmethod
    def unordered_equal_check(msg: str, expected, actual):
        norm_exp = normalize_nested(expected)
        norm_act = normalize_nested(actual)
        if norm_exp == norm_act:
            print(f"Test passed: {msg}")
        else:
            print(f"Test failed: {msg}\nExpected: {repr(expected)}\nActual:   {repr(actual)}")
            raise Exception(f"Test failed: {msg}")

    boolCheck = bool_check
    equalCheck = equal_check
    unorderedEqualCheck = unordered_equal_check
`

// TypescriptHarness provides TypeScript data structures and assertions.
const TypescriptHarness = `class ListNode {
  val: number;
  next: ListNode | null;
  constructor(val = 0, next: ListNode | null = null) {
    this.val = val;
    this.next = next;
  }
}

class TreeNode {
  val: number;
  left: TreeNode | null;
  right: TreeNode | null;
  constructor(val = 0, left: TreeNode | null = null, right: TreeNode | null = null) {
    this.val = val;
    this.left = left;
    this.right = right;
  }
}

class Node {
  val: number;
  neighbors: Node[];
  constructor(val = 0, neighbors: Node[] = []) {
    this.val = val;
    this.neighbors = neighbors;
  }
}

class Interval {
  start: number;
  end: number;
  constructor(start = 0, end = 0) {
    this.start = start;
    this.end = end;
  }
}

function listToLinkedList(arr: number[]): ListNode | null {
  if (!arr || arr.length === 0) return null;
  const head = new ListNode(arr[0]);
  let curr = head;
  for (let i = 1; i < arr.length; i++) {
    curr.next = new ListNode(arr[i]);
    curr = curr.next;
  }
  return head;
}

function linkedListToList(head: ListNode | null): number[] {
  const res: number[] = [];
  let curr = head;
  const seen = new Set<ListNode>();
  while (curr !== null) {
    if (seen.has(curr)) break;
    seen.add(curr);
    res.push(curr.val);
    curr = curr.next;
  }
  return res;
}

function makeCycle(arr: number[], pos: number): ListNode | null {
  const head = listToLinkedList(arr);
  if (pos === -1 || !head) return head;
  let tail: ListNode | null = head;
  let target: ListNode | null = null;
  let idx = 0;
  while (tail !== null) {
    if (idx === pos) target = tail;
    if (tail.next === null) break;
    tail = tail.next;
    idx++;
  }
  if (tail && target) {
    tail.next = target;
  }
  return head;
}

function listToTree(arr: (number | null)[]): TreeNode | null {
  if (!arr || arr.length === 0 || arr[0] === null) return null;
  const root = new TreeNode(arr[0]);
  const queue: TreeNode[] = [root];
  let i = 1;
  while (queue.length > 0 && i < arr.length) {
    const node = queue.shift()!;
    if (i < arr.length && arr[i] !== null) {
      node.left = new TreeNode(arr[i]!);
      queue.push(node.left);
    }
    i++;
    if (i < arr.length && arr[i] !== null) {
      node.right = new TreeNode(arr[i]!);
      queue.push(node.right);
    }
    i++;
  }
  return root;
}

function treeToList(root: TreeNode | null): (number | null)[] {
  if (!root) return [];
  const res: (number | null)[] = [];
  const queue: (TreeNode | null)[] = [root];
  while (queue.length > 0) {
    const node = queue.shift();
    if (node) {
      res.push(node.val);
      queue.push(node.left);
      queue.push(node.right);
    } else {
      res.push(null);
    }
  }
  while (res.length > 0 && res[res.length - 1] === null) {
    res.pop();
  }
  return res;
}

function intsToTree(...vals: number[]): TreeNode | null {
  if (!vals || vals.length === 0) return null;
  return listToTree(vals);
}

function treeToInts(root: TreeNode | null): number[] {
  const raw = treeToList(root);
  return raw.filter((v): v is number => v !== null);
}

function buildGraph(adj: number[][]): Node | null {
  if (!adj || adj.length === 0) return null;
  const nodes = adj.map((_, i) => new Node(i + 1));
  adj.forEach((neighbors, i) => {
    neighbors.forEach(nei => {
      nodes[i].neighbors.push(nodes[nei - 1]);
    });
  });
  return nodes[0];
}

function graphToAdj(node: Node | null): number[][] {
  if (!node) return [];
  const visited = new Map<number, Node>();
  function dfs(n: Node) {
    if (visited.has(n.val)) return;
    visited.set(n.val, n);
    for (const nei of n.neighbors) {
      dfs(nei);
    }
  }
  dfs(node);
  const adj: number[][] = [];
  for (let i = 1; i <= visited.size; i++) {
    const n = visited.get(i);
    adj.push(n ? n.neighbors.map(nei => nei.val) : []);
  }
  return adj;
}

function normalizeNested(groups: any): any {
  if (!Array.isArray(groups)) return groups;
  const normalized = groups.map(g => normalizeNested(g));
  return normalized.sort((a, b) => {
    const sa = JSON.stringify(a);
    const sb = JSON.stringify(b);
    return sa.localeCompare(sb);
  });
}

function sortStrings(arr: string[]): string[] {
  return [...arr].sort();
}

function sortInts(arr: number[]): number[] {
  return [...arr].sort((a, b) => a - b);
}

function deepEquals(a: any, b: any): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEquals(a[i], b[i])) return false;
    }
    return true;
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, key) || !deepEquals(a[key], b[key])) {
      return false;
    }
  }
  return true;
}

const Tests = {
  boolCheck(msg: string, b: boolean) {
    if (b) {
      console.log("Test passed: " + msg);
    } else {
      console.log("Test failed: " + msg);
      throw new Error("Test failed: " + msg);
    }
  },
  bool_check(msg: string, b: boolean) {
    return this.boolCheck(msg, b);
  },
  equalCheck(msg: string, expected: any, actual: any) {
    if (deepEquals(expected, actual)) {
      console.log("Test passed: " + msg);
    } else {
      console.log("Test failed: " + msg + "\nExpected: " + JSON.stringify(expected) + "\nActual:   " + JSON.stringify(actual));
      throw new Error("Test failed: " + msg);
    }
  },
  equal_check(msg: string, expected: any, actual: any) {
    return this.equalCheck(msg, expected, actual);
  },
  unorderedEqualCheck(msg: string, expected: any, actual: any) {
    const normExp = normalizeNested(expected);
    const normAct = normalizeNested(actual);
    if (deepEquals(normExp, normAct)) {
      console.log("Test passed: " + msg);
    } else {
      console.log("Test failed: " + msg + "\nExpected: " + JSON.stringify(expected) + "\nActual:   " + JSON.stringify(actual));
      throw new Error("Test failed: " + msg);
    }
  },
  unordered_equal_check(msg: string, expected: any, actual: any) {
    return this.unorderedEqualCheck(msg, expected, actual);
  }
};
`

// CHarness provides standard C types, memory helpers, and test assertions.
const CHarness = `#ifndef _CODEBOOK_HARNESS_C_
#define _CODEBOOK_HARNESS_C_

#include <stdio.h>
#include <stdlib.h>
#include <stdbool.h>
#include <string.h>
#include <limits.h>

typedef struct ListNode {
    int val;
    struct ListNode *next;
} ListNode;

typedef struct TreeNode {
    int val;
    struct TreeNode *left;
    struct TreeNode *right;
} TreeNode;

typedef struct Node {
    int val;
    int numNeighbors;
    struct Node **neighbors;
} Node;

typedef struct Interval {
    int start;
    int end;
} Interval;

static inline ListNode* create_list_node(int val) {
    ListNode* node = (ListNode*)malloc(sizeof(ListNode));
    node->val = val;
    node->next = NULL;
    return node;
}

static inline TreeNode* create_tree_node(int val) {
    TreeNode* node = (TreeNode*)malloc(sizeof(TreeNode));
    node->val = val;
    node->left = NULL;
    node->right = NULL;
    return node;
}

static inline int* make_int(int v) {
    int* ptr = (int*)malloc(sizeof(int));
    *ptr = v;
    return ptr;
}

static void _harness_bool_check(const char* msg, bool condition) {
    if (condition) {
        printf("Test passed: %s\n", msg);
    } else {
        printf("Test failed: %s\n", msg);
        exit(1);
    }
}

static void _harness_equal_check_int(const char* msg, int expected, int actual) {
    if (expected == actual) {
        printf("Test passed: %s\n", msg);
    } else {
        printf("Test failed: %s\nExpected: %d\nActual:   %d\n", msg, expected, actual);
        exit(1);
    }
}

static void _harness_equal_check_long(const char* msg, long long expected, long long actual) {
    if (expected == actual) {
        printf("Test passed: %s\n", msg);
    } else {
        printf("Test failed: %s\nExpected: %lld\nActual:   %lld\n", msg, expected, actual);
        exit(1);
    }
}

static void _harness_equal_check_double(const char* msg, double expected, double actual) {
    double diff = expected - actual;
    if (diff < 0) diff = -diff;
    if (diff < 1e-6) {
        printf("Test passed: %s\n", msg);
    } else {
        printf("Test failed: %s\nExpected: %f\nActual:   %f\n", msg, expected, actual);
        exit(1);
    }
}

static void _harness_equal_check_str(const char* msg, const char* expected, const char* actual) {
    if (expected == actual || (expected && actual && strcmp(expected, actual) == 0)) {
        printf("Test passed: %s\n", msg);
    } else {
        printf("Test failed: %s\nExpected: %s\nActual:   %s\n", msg, expected ? expected : "NULL", actual ? actual : "NULL");
        exit(1);
    }
}

typedef struct {
    void (*bool_check)(const char* msg, bool b);
    void (*equal_check_int)(const char* msg, int exp, int act);
    void (*equal_check_long)(const char* msg, long long exp, long long act);
    void (*equal_check_double)(const char* msg, double exp, double act);
    void (*equal_check_str)(const char* msg, const char* exp, const char* act);
} _HarnessTests;

static const _HarnessTests Tests = {
    .bool_check = _harness_bool_check,
    .equal_check_int = _harness_equal_check_int,
    .equal_check_long = _harness_equal_check_long,
    .equal_check_double = _harness_equal_check_double,
    .equal_check_str = _harness_equal_check_str,
};

#endif
`

// CppHarness provides C++ data structures and assertions.
const CppHarness = `#ifndef _CODEBOOK_HARNESS_HPP_
#define _CODEBOOK_HARNESS_HPP_

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <functional>
#include <iostream>
#include <map>
#include <memory>
#include <numeric>
#include <optional>
#include <queue>
#include <set>
#include <stack>
#include <string>
#include <tuple>
#include <type_traits>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <variant>
#include <vector>

struct ListNode {
  int val;
  ListNode *next;
  ListNode(int x = 0, ListNode *n = nullptr) : val(x), next(n) {}
};

struct TreeNode {
  int val;
  TreeNode *left;
  TreeNode *right;
  TreeNode(int x = 0, TreeNode *l = nullptr, TreeNode *r = nullptr)
      : val(x), left(l), right(r) {}
};

struct Node {
  int val;
  std::vector<Node *> neighbors;
  Node(int _val = 0, std::vector<Node *> _neighbors = {})
      : val(_val), neighbors(_neighbors) {}
};

struct Interval {
  int start;
  int end;
  Interval(int s = 0, int e = 0) : start(s), end(e) {}
  bool operator==(const Interval &other) const {
    return start == other.start && end == other.end;
  }
};

struct _TestsRunner {
  static void bool_check(const std::string &msg, bool condition) {
    if (condition) {
      printf("Test passed: %s\n", msg.c_str());
      fflush(stdout);
    } else {
      printf("Test failed: %s\n", msg.c_str());
      fflush(stdout);
      std::exit(1);
    }
  }

  template <typename T, typename U>
  static void equal_check(const std::string &msg, const T &expected, const U &actual) {
    if (expected == actual) {
      printf("Test passed: %s\n", msg.c_str());
      fflush(stdout);
    } else {
      printf("Test failed: %s\n", msg.c_str());
      fflush(stdout);
      std::exit(1);
    }
  }
};

static const _TestsRunner Tests;

#endif
`

// OcamlHarness provides OCaml data structures and assertions.
const OcamlHarness = `type list_node = {
  mutable val_ : int;
  mutable next : list_node option;
}

let create_list_node v = { val_ = v; next = None }

type tree_node = {
  mutable val_ : int;
  mutable left : tree_node option;
  mutable right : tree_node option;
}

let create_tree_node v = { val_ = v; left = None; right = None }

type graph_node = {
  mutable val_ : int;
  mutable neighbors : graph_node list;
}

let create_graph_node v = { val_ = v; neighbors = [] }

type interval = {
  start : int;
  end_ : int;
}

module Tests = struct
  let bool_check msg b =
    if b then
      Printf.printf "Test passed: %s\n" msg
    else begin
      Printf.printf "Test failed: %s\n" msg;
      failwith "Test failed"
    end

  let equal_check msg expected actual =
    if expected = actual then
      Printf.printf "Test passed: %s\n" msg
    else begin
      Printf.printf "Test failed: %s\n" msg;
      failwith "Test failed"
    end
end
`

// GoHarness provides standard Go types, helpers, and TestHarness for Go execution.
const GoHarness = `package main

import (
	"fmt"
	"reflect"
	"sort"
)

type ListNode struct {
	Val  int
	Next *ListNode
}

type TreeNode struct {
	Val   int
	Left  *TreeNode
	Right *TreeNode
}

type Node struct {
	Val       int
	Neighbors []*Node
}

type Interval struct {
	Start int
	End   int
}

func MakeInt(v int) *int {
	return &v
}

func ListToLinkedList(arr []int) *ListNode {
	if len(arr) == 0 {
		return nil
	}
	head := &ListNode{Val: arr[0]}
	curr := head
	for i := 1; i < len(arr); i++ {
		curr.Next = &ListNode{Val: arr[i]}
		curr = curr.Next
	}
	return head
}

func LinkedListToList(head *ListNode) []int {
	res := []int{}
	curr := head
	visited := make(map[*ListNode]bool)
	for curr != nil {
		if visited[curr] {
			break
		}
		visited[curr] = true
		res = append(res, curr.Val)
		curr = curr.Next
	}
	return res
}

func MakeCycle(arr []int, pos int) *ListNode {
	head := ListToLinkedList(arr)
	if pos == -1 || head == nil {
		return head
	}
	tail := head
	var target *ListNode
	idx := 0
	for tail != nil {
		if idx == pos {
			target = tail
		}
		if tail.Next == nil {
			break
		}
		tail = tail.Next
		idx++
	}
	if tail != nil && target != nil {
		tail.Next = target
	}
	return head
}

func IntsToTree(vals ...int) *TreeNode {
	if len(vals) == 0 {
		return nil
	}
	root := &TreeNode{Val: vals[0]}
	queue := []*TreeNode{root}
	i := 1
	for len(queue) > 0 && i < len(vals) {
		node := queue[0]
		queue = queue[1:]
		if i < len(vals) {
			node.Left = &TreeNode{Val: vals[i]}
			queue = append(queue, node.Left)
		}
		i++
		if i < len(vals) {
			node.Right = &TreeNode{Val: vals[i]}
			queue = append(queue, node.Right)
		}
		i++
	}
	return root
}

func TreeToInts(root *TreeNode) []int {
	if root == nil {
		return []int{}
	}
	res := []int{}
	queue := []*TreeNode{root}
	for len(queue) > 0 {
		node := queue[0]
		queue = queue[1:]
		if node != nil {
			res = append(res, node.Val)
			queue = append(queue, node.Left)
			queue = append(queue, node.Right)
		}
	}
	return res
}

func ListToTree(arr []*int) *TreeNode {
	if len(arr) == 0 || arr[0] == nil {
		return nil
	}
	root := &TreeNode{Val: *arr[0]}
	queue := []*TreeNode{root}
	i := 1
	for len(queue) > 0 && i < len(arr) {
		node := queue[0]
		queue = queue[1:]
		if i < len(arr) && arr[i] != nil {
			node.Left = &TreeNode{Val: *arr[i]}
			queue = append(queue, node.Left)
		}
		i++
		if i < len(arr) && arr[i] != nil {
			node.Right = &TreeNode{Val: *arr[i]}
			queue = append(queue, node.Right)
		}
		i++
	}
	return root
}

func TreeToList(root *TreeNode) []*int {
	if root == nil {
		return []*int{}
	}
	res := []*int{}
	queue := []*TreeNode{root}
	for len(queue) > 0 {
		node := queue[0]
		queue = queue[1:]
		if node != nil {
			val := node.Val
			res = append(res, &val)
			queue = append(queue, node.Left)
			queue = append(queue, node.Right)
		} else {
			res = append(res, nil)
		}
	}
	for len(res) > 0 && res[len(res)-1] == nil {
		res = res[:len(res)-1]
	}
	return res
}

func BuildGraph(adj [][]int) *Node {
	if len(adj) == 0 {
		return nil
	}
	nodes := make([]*Node, len(adj))
	for i := range adj {
		nodes[i] = &Node{Val: i + 1}
	}
	for i, neighbors := range adj {
		for _, nei := range neighbors {
			nodes[i].Neighbors = append(nodes[i].Neighbors, nodes[nei-1])
		}
	}
	return nodes[0]
}

func GraphToAdj(node *Node) [][]int {
	if node == nil {
		return [][]int{}
	}
	visited := make(map[int]*Node)
	var dfs func(n *Node)
	dfs = func(n *Node) {
		if _, ok := visited[n.Val]; ok {
			return
		}
		visited[n.Val] = n
		for _, nei := range n.Neighbors {
			dfs(nei)
		}
	}
	dfs(node)
	adj := make([][]int, len(visited))
	for i := 1; i <= len(visited); i++ {
		if n, ok := visited[i]; ok {
			row := []int{}
			for _, nei := range n.Neighbors {
				row = append(row, nei.Val)
			}
			adj[i-1] = row
		} else {
			adj[i-1] = []int{}
		}
	}
	return adj
}

func NormalizeNested(groups [][]int) [][]int {
	res := make([][]int, len(groups))
	for i, g := range groups {
		cp := append([]int{}, g...)
		sort.Ints(cp)
		res[i] = cp
	}
	sort.Slice(res, func(i, j int) bool {
		if len(res[i]) != len(res[j]) {
			return len(res[i]) < len(res[j])
		}
		for k := 0; k < len(res[i]); k++ {
			if res[i][k] != res[j][k] {
				return res[i][k] < res[j][k]
			}
		}
		return false
	})
	return res
}

func NormalizeNestedStrings(groups [][]string) [][]string {
	res := make([][]string, len(groups))
	for i, g := range groups {
		cp := append([]string{}, g...)
		sort.Strings(cp)
		res[i] = cp
	}
	sort.Slice(res, func(i, j int) bool {
		if len(res[i]) != len(res[j]) {
			return len(res[i]) < len(res[j])
		}
		for k := 0; k < len(res[i]); k++ {
			if res[i][k] != res[j][k] {
				return res[i][k] < res[j][k]
			}
		}
		return false
	})
	return res
}

func SortStrings(words []string) []string {
	cp := append([]string{}, words...)
	sort.Strings(cp)
	return cp
}

func SortInts(arr []int) []int {
	cp := append([]int{}, arr...)
	sort.Ints(cp)
	return cp
}

func deepEqual(expected, actual interface{}) bool {
	if reflect.DeepEqual(expected, actual) {
		return true
	}
	v1 := reflect.ValueOf(expected)
	v2 := reflect.ValueOf(actual)
	if !v1.IsValid() && !v2.IsValid() {
		return true
	}
	if !v1.IsValid() || !v2.IsValid() {
		return false
	}
	if (v1.Kind() == reflect.Slice || v1.Kind() == reflect.Array) &&
		(v2.Kind() == reflect.Slice || v2.Kind() == reflect.Array) {
		if v1.Len() == 0 && v2.Len() == 0 {
			return true
		}
		if v1.Len() != v2.Len() {
			return false
		}
		for i := 0; i < v1.Len(); i++ {
			if !deepEqual(v1.Index(i).Interface(), v2.Index(i).Interface()) {
				return false
			}
		}
		return true
	}
	if v1.Kind() == reflect.Map && v2.Kind() == reflect.Map {
		if v1.Len() == 0 && v2.Len() == 0 {
			return true
		}
		if v1.Len() != v2.Len() {
			return false
		}
		for _, key := range v1.MapKeys() {
			val1 := v1.MapIndex(key)
			val2 := v2.MapIndex(key)
			if !val2.IsValid() || !deepEqual(val1.Interface(), val2.Interface()) {
				return false
			}
		}
		return true
	}
	if v1.Kind() == reflect.Ptr && v2.Kind() == reflect.Ptr {
		if v1.IsNil() && v2.IsNil() {
			return true
		}
		if v1.IsNil() || v2.IsNil() {
			return false
		}
		return deepEqual(v1.Elem().Interface(), v2.Elem().Interface())
	}
	if v1.Kind() == reflect.Struct && v2.Kind() == reflect.Struct && v1.Type() == v2.Type() {
		for i := 0; i < v1.NumField(); i++ {
			if !deepEqual(v1.Field(i).Interface(), v2.Field(i).Interface()) {
				return false
			}
		}
		return true
	}
	return false
}

type TestHarness struct{}

var Tests TestHarness

func (t TestHarness) BoolCheck(msg string, b bool) {
	if b {
		fmt.Printf("Test passed: %s\n", msg)
	} else {
		fmt.Printf("Test failed: %s\n", msg)
		panic(fmt.Sprintf("Test failed: %s", msg))
	}
}

func (t TestHarness) bool_check(msg string, b bool) {
	t.BoolCheck(msg, b)
}

func (t TestHarness) EqualCheck(msg string, expected, actual interface{}) {
	if deepEqual(expected, actual) {
		fmt.Printf("Test passed: %s\n", msg)
	} else {
		fmt.Printf("Test failed: %s\nExpected: %#v\nActual:   %#v\n", msg, expected, actual)
		panic(fmt.Sprintf("Test failed: %s", msg))
	}
}

func (t TestHarness) equal_check(msg string, expected, actual interface{}) {
	t.EqualCheck(msg, expected, actual)
}

func (t TestHarness) UnorderedEqualCheck(msg string, expected, actual interface{}) {
	switch exp := expected.(type) {
	case [][]int:
		if act, ok := actual.([][]int); ok {
			t.EqualCheck(msg, NormalizeNested(exp), NormalizeNested(act))
			return
		}
	case [][]string:
		if act, ok := actual.([][]string); ok {
			t.EqualCheck(msg, NormalizeNestedStrings(exp), NormalizeNestedStrings(act))
			return
		}
	}
	t.EqualCheck(msg, expected, actual)
}

func (t TestHarness) unordered_equal_check(msg string, expected, actual interface{}) {
	t.UnorderedEqualCheck(msg, expected, actual)
}
`

// PrepareSourceCode merges harness, user code, and test code appropriately for each language.
func PrepareSourceCode(lang string, userCode string, testCode string) string {
	testCode = strings.TrimSpace(testCode)
	if testCode == "" {
		return userCode
	}

	switch lang {
	case "python":
		return PythonHarness + "\n\n" + userCode + "\n\n" + testCode
	case "typescript":
		return TypescriptHarness + "\n\n" + userCode + "\n\n" + testCode
	case "c":
		mainRegex := regexp.MustCompile(`\b(?:int\s+)?main\s*\(`)
		userHasMain := mainRegex.MatchString(userCode)
		testHasMain := mainRegex.MatchString(testCode)

		var sb strings.Builder
		sb.WriteString(CHarness)
		sb.WriteString("\n\n")

		if userHasMain && testHasMain {
			sb.WriteString("#define main __user_unused_main\n")
			sb.WriteString(userCode)
			sb.WriteString("\n#undef main\n\n")
		} else {
			sb.WriteString(userCode)
			sb.WriteString("\n\n")
		}

		sb.WriteString(testCode)
		if !userHasMain && !testHasMain {
			sb.WriteString("\n\nint main(void) { return 0; }\n")
		}
		return sb.String()

	case "cpp":
		mainRegex := regexp.MustCompile(`\b(?:int\s+)?main\s*\(`)
		userHasMain := mainRegex.MatchString(userCode)
		testHasMain := mainRegex.MatchString(testCode)

		var sb strings.Builder
		sb.WriteString(CppHarness)
		sb.WriteString("\n\n")

		if userHasMain && testHasMain {
			sb.WriteString("#define main __user_unused_main\n")
			sb.WriteString(userCode)
			sb.WriteString("\n#undef main\n\n")
		} else {
			sb.WriteString(userCode)
			sb.WriteString("\n\n")
		}

		sb.WriteString(testCode)
		if !userHasMain && !testHasMain {
			sb.WriteString("\n\nint main() { return 0; }\n")
		}
		return sb.String()

	case "ocaml":
		return OcamlHarness + "\n\n" + userCode + "\n\n" + testCode

	case "go":
		uc := strings.TrimSpace(userCode)
		if !strings.Contains(uc, "package main") {
			uc = "package main\n\n" + uc
		}

		tc := testCode
		if !strings.Contains(tc, "func main()") {
			tc = "func main() {\n\t" + tc + "\n}"
		}
		return uc + "\n\n" + tc

	default:
		return userCode + "\n\n" + testCode
	}
}
