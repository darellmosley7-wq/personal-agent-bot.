export const snapshot: Record<string, Record<string, { name: string; required?: boolean; minLength?: number; maxLength?: number }>> = {
  "getBot": {},
  "updateProfile": {
    "name": {
      "name": "name",
      "minLength": 1,
      "maxLength": 40,
      "required": true
    },
    "avatar": {
      "name": "avatar",
      "minLength": 1,
      "maxLength": 8,
      "required": true
    },
    "color": {
      "name": "color",
      "minLength": 1,
      "maxLength": 16,
      "required": true
    },
    "personality": {
      "name": "personality",
      "maxLength": 2000
    },
    "instructions": {
      "name": "instructions",
      "maxLength": 2000
    },
    "greeting": {
      "name": "greeting",
      "maxLength": 300
    }
  },
  "setLearnEnabled": {},
  "listThreads": {
    "query": {
      "name": "query",
      "maxLength": 200
    }
  },
  "createThread": {
    "title": {
      "name": "title",
      "maxLength": 80
    }
  },
  "renameThread": {
    "title": {
      "name": "title",
      "minLength": 1,
      "maxLength": 80,
      "required": true
    }
  },
  "deleteThread": {},
  "listTraining": {
    "query": {
      "name": "query",
      "maxLength": 200
    }
  },
  "addNote": {
    "content": {
      "name": "content",
      "minLength": 1,
      "maxLength": 2000,
      "required": true
    }
  },
  "updateNote": {
    "content": {
      "name": "content",
      "minLength": 1,
      "maxLength": 2000,
      "required": true
    }
  },
  "deleteNote": {},
  "importNotes": {},
  "addExample": {
    "question": {
      "name": "question",
      "minLength": 1,
      "maxLength": 500,
      "required": true
    },
    "answer": {
      "name": "answer",
      "minLength": 1,
      "maxLength": 1000,
      "required": true
    }
  },
  "updateExample": {
    "question": {
      "name": "question",
      "minLength": 1,
      "maxLength": 500,
      "required": true
    },
    "answer": {
      "name": "answer",
      "minLength": 1,
      "maxLength": 1000,
      "required": true
    }
  },
  "deleteExample": {},
  "listMemories": {
    "query": {
      "name": "query",
      "maxLength": 200
    }
  },
  "addMemory": {
    "content": {
      "name": "content",
      "minLength": 1,
      "maxLength": 500,
      "required": true
    }
  },
  "updateMemory": {
    "content": {
      "name": "content",
      "minLength": 1,
      "maxLength": 500,
      "required": true
    }
  },
  "deleteMemory": {},
  "clearMemories": {},
  "listMessages": {},
  "chat": {
    "message": {
      "name": "message",
      "minLength": 1,
      "maxLength": 2000,
      "required": true
    }
  },
  "clearChat": {},
  "exportData": {},
  "listFiles": {},
  "readFile": {},
  "saveFile": {
    "name": {
      "name": "name",
      "minLength": 1,
      "maxLength": 120,
      "required": true
    },
    "content": {
      "name": "content",
      "maxLength": 50000
    }
  },
  "deleteFile": {},
  "runCode": {
    "code": {
      "name": "code",
      "minLength": 1,
      "maxLength": 50000,
      "required": true
    }
  },
  "terminal": {
    "command": {
      "name": "command",
      "minLength": 1,
      "maxLength": 500,
      "required": true
    }
  },
  "terminalHistory": {},
  "clearTerminalHistory": {},
  "resetBot": {}
};
