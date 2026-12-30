package com.zhengxian.study;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;
import com.zhengxian.study.plugins.StudyAsrPlugin;
import com.zhengxian.study.plugins.StudyPrintPlugin;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(StudyAsrPlugin.class);
        registerPlugin(StudyPrintPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
